/**
 * App thợ: lời mời nhận đơn (offer) và toàn bộ quá trình thực hiện đơn.
 *
 * Luồng trạng thái phía thợ:  accepted -> on_the_way -> arrived -> in_progress -> completed
 *   - Bắt đầu sửa: thợ xác nhận đã kiểm tra an toàn điện (ngắt nguồn, thử điện, đồ bảo hộ, báo khách)
 *   - Báo giá phát sinh: chỉ ở bước "Đã đến" (xem hiện trạng xong, TRƯỚC khi sửa). Đang chờ khách trả lời
 *     thì chưa bắt đầu sửa được; mỗi đơn tối đa 1 báo giá được khách đồng ý
 *   - Hoàn thành cần >= 1 ảnh sau khi sửa
 *   - Huỷ khi chưa tới nơi: đơn quay lại tìm thợ khác; huỷ khi đã tới: đơn bị huỷ; đang sửa: không huỷ được
 */
import { pool, q, sql } from '../../config/db.js';
import { settings } from '../../config/settings.js';
import { AppError } from '../../utils/AppError.js';
import { transaction } from '../../utils/tx.js';
import { givenName, money } from '../../utils/vn.js';
import { addHistory } from '../customer/common.js';
import { emitOrderUpdated, notify } from '../shared/notify.service.js';
import * as dispatch from '../matching/dispatch.service.js';
import { OPEN_JOB_STATUSES, commissionOf } from './state.js';

//bước kế tiếp của mỗi trạng thái (dùng trong advanceStatus và jobDetail: next_status)
export const NEXT_STATUS = { accepted: 'on_the_way', on_the_way: 'arrived', arrived: 'in_progress', in_progress: 'completed' };
//chữ trên nút / thanh vuốt của bước kế tiếp (jobDetail trả về next_action)
const NEXT_ACTION = {
  on_the_way: 'Bắt đầu di chuyển',
  arrived: 'Tôi đã đến nơi',
  in_progress: 'Bắt đầu sửa chữa',
  completed: 'Hoàn thành công việc',
};
//tiêu đề + nội dung thông báo gửi KHÁCH mỗi khi thợ chuyển bước (dùng trong advanceStatus)
const CUSTOMER_TEXT = {
  on_the_way: (o, name) => ['Thợ đang tới', `${name} đang trên đường tới chỗ bạn`],
  arrived: (o, name) => ['Thợ đã đến nơi', `${name} đã tới địa chỉ của bạn, bạn ra đón thợ nhé`],
  in_progress: (o) => ['Bắt đầu sửa chữa', `Đơn ${o.code} đang được thực hiện`],
  completed: (o, name, total) => ['Đơn đã hoàn thành', `Đơn ${o.code} đã xong, tổng tiền ${money(total)}. Vui lòng thanh toán và đánh giá thợ`],
};
//3 tab con ở màn Công việc -> các trạng thái tương ứng (listJobs dùng). active = OPEN_JOB_STATUSES (accepted, on_the_way, arrived, in_progress)
export const JOB_GROUPS = {
  active: OPEN_JOB_STATUSES,
  completed: ['completed'],
  cancelled: ['cancelled'],
  history: ['completed', 'cancelled'],
};
const CHAT_STATUSES = ['accepted', 'on_the_way', 'arrived', 'in_progress', 'completed']; //nhắn tin được ở các trạng thái này (jobDetail trả can_chat)
const QUOTE_STATUS = 'arrived'; // báo giá phát sinh: đã đến nơi xem hiện trạng, chưa bắt đầu sửa
const PHOTO_STATUSES = { before: ['arrived', 'in_progress'], after: ['in_progress'] }; //ảnh TRƯỚC khi sửa: thêm được khi arrived / in_progress · ảnh SAU: chỉ khi in_progress
const MAX_PHOTOS_PER_KIND = 6; //tối đa 6 ảnh mỗi loại (trước / sau). Đổi số này thì đổi cả MAX_PICK trong app (components/Photos.tsx) và số 6 ở job.controller.js (addPhotos)
const PHONE_VISIBLE_DAYS_AFTER = 7; //đơn xong được 7 ngày thì ẩn SĐT khách với thợ (jobDetail: phoneVisible)

// ── Offer ─────────────────────────────────────────────────────────────────────

const OFFER_SQL = `
  SELECT f.id, f.order_id, f.status, f.offered_at, f.expires_at,
         GREATEST(0, CEIL(EXTRACT(EPOCH FROM f.expires_at - NOW())))::int AS expires_in_seconds,
         ROUND(EXTRACT(EPOCH FROM f.expires_at - f.offered_at))::int AS timeout_seconds,
         f.distance_km,
         o.code, o.service_id, s.name AS service_name, c.name AS category_name, o.description, o.image_urls,
         o.address_text, ST_Y(o.location::geometry) AS latitude, ST_X(o.location::geometry) AS longitude,
         o.estimated_price, u.full_name AS customer_full_name
  FROM order_offers f
  JOIN orders o ON o.id = f.order_id
  JOIN services s ON s.id = o.service_id
  JOIN service_categories c ON c.id = s.category_id
  JOIN users u ON u.id = o.customer_id`;

//sửa lại 1 dòng lời mời trước khi gửi app: thêm tiền thợ ước nhận (giá − 15%), chỉ để tên gọi của khách (VD "Bình")
const offerOut = ({ customer_full_name, ...f }) => ({
  ...f, //giữ nguyên các cột của dòng lời mời
  estimated_earning: f.estimated_price - commissionOf(f.estimated_price), //tiền thợ ước nhận = giá công − phí 15% (VD 300.000 − 45.000 = 255.000)
  commission_rate: settings.commissionRate, //tỷ lệ phí (0,15) để app hiện "phí nền tảng 15%"
  customer_name: givenName(customer_full_name), // chưa nhận đơn: chỉ hiện tên gọi
});

/** Lời mời đang chờ thợ trả lời (null nếu không có) */
// ===== HÀM currentOffer: LẤY LỜI MỜI ĐANG CHỜ THỢ =====
// CHẠY KHI: app thợ có tín hiệu offer:new (hoặc hỏi định kỳ) -> GET /api/worker/offers/current
// DÙNG Ở: hàm currentOffer trong job.controller.js
// CSDL: chỉ ĐỌC order_offers, orders, services, service_categories, users (câu OFFER_SQL ở trên), không sửa gì
export async function currentOffer(workerId) {
  const { rows } = await q( //chạy câu SQL: OFFER_SQL (lấy thông tin lời mời + đơn + dịch vụ + tên khách) thêm điều kiện ở dưới
    `${OFFER_SQL}
     WHERE f.worker_id = $1 AND f.status = 'offered' AND f.expires_at > NOW() AND o.status = 'matching'
     ORDER BY f.offered_at DESC LIMIT 1`, //lời mời của thợ này ($1), đang chờ trả lời, chưa hết 60 giây, đơn vẫn đang tìm thợ · lấy 1 lời mời mới nhất (f.worker_id = $1: lời mời của thợ đang hỏi. $1 là id thợ lấy từ token, ví dụ thợ Sáng | f.status = 'offered': lời mời đang chờ trả lời, chưa nhận, chưa bỏ qua, chưa bị đóng | f.expires_at > NOW(): chưa hết 60 giây | o.status = 'matching': đơn vẫn đang tìm thợ, khách chưa huỷ)
    [workerId],
  );
  return rows[0] ? offerOut(rows[0]) : null; //(Hiểu đơn giản: Có lời mời thì trả về để app hiện, không có thì trả null và app không hiện gì) có lời mời -> offerOut ở trên thêm tiền thợ nhận (giá trừ phí 15%), tên gọi của khách · không có -> null
}

// ===== HÀM acceptOffer: THỢ NHẬN ĐƠN =====
// CHẠY KHI: thợ bấm "Nhận đơn" -> POST /api/worker/offers/:offerId/accept · DÙNG Ở: acceptOffer trong job.controller.js
export async function acceptOffer(workerId, offerId) {
  const orderId = await dispatch.acceptOffer(workerId, offerId); //1. gọi acceptOffer trong matching/dispatch.service.js: kiểm tra rồi giao đơn cho thợ (phần nhận đơn thật nằm ở đó), trả về id đơn
  return jobDetail(workerId, orderId); //2. đọc chi tiết việc vừa nhận (khách, địa chỉ, giá...) trả về app để mở màn Chi tiết việc
}

// ===== HÀM rejectOffer: THỢ BỎ QUA LỜI MỜI =====
// CHẠY KHI: thợ bấm "Bỏ qua" -> POST /api/worker/offers/:offerId/reject · DÙNG Ở: rejectOffer trong job.controller.js
// chuyển thẳng sang rejectOffer trong matching/dispatch.service.js (SỬA order_offers.status = 'rejected'; đơn được mời thợ khác ở nhịp sau)
export const rejectOffer = (workerId, offerId) => dispatch.rejectOffer(workerId, offerId);

// ── Danh sách / chi tiết đơn ──────────────────────────────────────────────────

//Câu SQL dùng chung lấy 1 "thẻ đơn" (danh sách Công việc + phần đầu Chi tiết việc). ĐỌC orders, services, service_categories, users,
//payments (lần trả tiền thành công gần nhất), messages (đếm tin khách chưa đọc), reviews (số sao).
//net_earning = tiền khách trả − phí 15% (chỉ có khi đã trả) · cancelled_by_role = ai huỷ: worker / customer / system / admin
const ITEM_SQL = `
  SELECT o.id, o.code, o.status, o.service_id, s.name AS service_name, c.name AS category_name, o.address_text,
         ST_Y(o.location::geometry) AS latitude, ST_X(o.location::geometry) AS longitude,
         o.created_at, o.accepted_at, o.started_at, o.completed_at, o.cancelled_at,
         o.estimated_price, o.extra_amount, o.final_price,
         COALESCE(o.final_price, o.estimated_price + o.extra_amount) AS total_amount,
         o.customer_id, cu.full_name AS customer_name,
         pay.id IS NOT NULL AS paid, pay.method AS payment_method,
         CASE WHEN pay.id IS NOT NULL
              THEN pay.amount - COALESCE(o.commission_amount, ROUND(pay.amount * $2)) END AS net_earning,
         (SELECT COUNT(*) FROM messages m
          WHERE m.order_id = o.id AND m.sender_id <> $1 AND m.read_at IS NULL)::int AS unread_messages,
         r.rating,
         -- Đơn đã huỷ: ai huỷ (nhìn từ phía thợ đang xem) và lý do
         CASE WHEN o.status <> 'cancelled' THEN NULL
              WHEN o.cancelled_by = $1 THEN 'worker'
              WHEN o.cancelled_by = o.customer_id THEN 'customer'
              WHEN o.cancelled_by IS NULL THEN 'system'
              ELSE 'admin' END AS cancelled_by_role,
         CASE WHEN o.status = 'cancelled' THEN o.cancel_reason END AS cancel_reason,
         FALSE AS handed_over
  FROM orders o
  JOIN services s ON s.id = o.service_id
  JOIN service_categories c ON c.id = s.category_id
  JOIN users cu ON cu.id = o.customer_id
  LEFT JOIN LATERAL (SELECT p.id, p.method, p.amount FROM payments p
                     WHERE p.order_id = o.id AND p.status = 'success' ORDER BY p.paid_at DESC LIMIT 1) pay ON TRUE
  LEFT JOIN reviews r ON r.order_id = o.id`;

/** Thẻ đơn cho danh sách, giữ đúng thứ tự ids truyền vào */
// HÀM jobItems: lấy thẻ đơn theo danh sách id, CHỈ đơn đứng tên thợ này (o.worker_id = $1). DÙNG Ở: jobDetail
export async function jobItems(workerId, ids) {
  if (!ids.length) return []; //không có id nào -> trả rỗng
  const { rows } = await q(`${ITEM_SQL} WHERE o.worker_id = $1 AND o.id = ANY($3::bigint[])`, [workerId, settings.commissionRate, ids]); //chạy ITEM_SQL, chỉ lấy đơn đứng tên thợ này ($1) và nằm trong danh sách ids ($3); $2 = tỷ lệ phí để tính net_earning
  const byId = new Map(rows.map((r) => [Number(r.id), r])); //xếp kết quả theo id cho dễ tra
  return ids.map((id) => byId.get(Number(id))).filter(Boolean); //trả lại đúng thứ tự ids truyền vào, bỏ id không tìm thấy (đơn không phải của thợ)
}

/**
 * Đơn thợ đã nhận rồi "Hủy nhận việc" khi chưa tới nơi: đơn quay lại hàng đợi và chuyển cho thợ khác nên không còn
 * đứng tên thợ này (orders.worker_id), nhưng thợ vẫn cần thấy lần huỷ đó -> vẫn hiện ở tab "Đã hủy" của thợ.
 * Chỉ trả thông tin thợ đã thấy lúc nhận; không trả tiền, tin nhắn, đánh giá của thợ khác. Không mở được chi tiết.
 */
const HANDED_OVER_SQL = `
  SELECT o.id, o.code, o.status, o.service_id, s.name AS service_name, c.name AS category_name, o.address_text,
         ST_Y(o.location::geometry) AS latitude, ST_X(o.location::geometry) AS longitude,
         o.created_at, NULL::timestamptz AS accepted_at, NULL::timestamptz AS started_at,
         NULL::timestamptz AS completed_at, f.responded_at AS cancelled_at,
         o.estimated_price, 0 AS extra_amount, NULL::numeric AS final_price, o.estimated_price AS total_amount,
         o.customer_id, cu.full_name AS customer_name, FALSE AS paid, NULL AS payment_method, NULL::numeric AS net_earning,
         0 AS unread_messages, NULL::int AS rating,
         'worker' AS cancelled_by_role, f.cancel_reason, TRUE AS handed_over,
         COUNT(*) OVER()::int AS total
  FROM order_offers f
  JOIN orders o ON o.id = f.order_id
  JOIN services s ON s.id = o.service_id
  JOIN service_categories c ON c.id = s.category_id
  JOIN users cu ON cu.id = o.customer_id
  WHERE f.worker_id = $1 AND f.status = 'cancelled' AND o.worker_id IS DISTINCT FROM $1`;

/** Tab "Đã hủy": đơn huỷ còn đứng tên thợ (khách / admin / thợ huỷ khi đã tới) + đơn thợ huỷ nhận đã chuyển thợ khác */
// HÀM listCancelled: tab "Đã hủy" = gộp 2 nguồn rồi xếp theo lúc huỷ, mới nhất trước
//   own:    đơn còn đứng tên thợ mà bị huỷ (khách huỷ, admin huỷ, hết 15 phút, thợ huỷ khi đã đến nơi)
//   handed: đơn thợ huỷ nhận lúc chưa tới nơi (order_offers.status = 'cancelled'), đơn đã chuyển thợ khác
// DÙNG Ở: listJobs khi group = 'cancelled'
async function listCancelled(workerId, { pageSize, offset }) {
  const lim = offset + pageSize; // lấy đủ phần đầu của cả 2 nguồn rồi trộn theo thời điểm huỷ
  const [own, handed] = await Promise.all([ //chạy 2 câu SQL cùng lúc:
    q(
      `SELECT t.*, COUNT(*) OVER()::int AS total FROM (${ITEM_SQL} WHERE o.worker_id = $1 AND o.status = 'cancelled') t
       ORDER BY t.cancelled_at DESC NULLS LAST, t.id DESC LIMIT $3`,
      [workerId, settings.commissionRate, lim], //own = đơn bị huỷ còn đứng tên thợ (orders.worker_id = thợ, orders.status = 'cancelled')
    ),
    q(`${HANDED_OVER_SQL} ORDER BY f.responded_at DESC NULLS LAST, o.id DESC LIMIT $2`, [workerId, lim]), //handed = đơn thợ đã huỷ nhận (order_offers.status = 'cancelled') và đã chuyển cho thợ khác
  ]);
  const at = (r) => new Date(r.cancelled_at ?? r.created_at).getTime(); //thời điểm huỷ của 1 dòng (không có thì lấy lúc tạo đơn)
  const merged = [...own.rows, ...handed.rows].sort((a, b) => at(b) - at(a) || Number(b.id) - Number(a.id)); //gộp 2 nguồn rồi xếp: huỷ gần nhất lên đầu
  return {
    items: merged.slice(offset, offset + pageSize).map(({ total, ...r }) => r), //cắt đúng trang cần lấy, bỏ cột total khỏi từng dòng
    total: (own.rows[0]?.total ?? 0) + (handed.rows[0]?.total ?? 0), //tổng số đơn của cả 2 nguồn (app dùng để biết còn trang không)
  };
}

// ===== HÀM listJobs: DANH SÁCH ĐƠN CỦA THỢ (màn Công việc) =====
// CHẠY KHI: app mở tab Công việc / đổi tab con / cuộn tải thêm -> GET /api/worker/orders?group=active&page=1
// DÙNG Ở: list trong job.controller.js
// CSDL: chỉ ĐỌC (ITEM_SQL ở trên). Đơn của thợ = orders.worker_id = id thợ, lọc orders.status theo JOB_GROUPS[group]
// Tab Đang làm xếp theo lúc nhận (accepted_at) mới nhất trước; Hoàn thành xếp theo lúc xong. Trả { items, total } để app chia trang
export async function listJobs(workerId, group, { pageSize, offset }) {
  if (group === 'cancelled') return listCancelled(workerId, { pageSize, offset }); //tab Đã hủy -> dùng hàm listCancelled ở trên
  const order = group === 'active' ? 'o.accepted_at DESC' : 'COALESCE(o.completed_at, o.cancelled_at, o.created_at) DESC, o.id DESC'; //cách xếp: tab Đang làm theo lúc nhận mới nhất · tab Hoàn thành theo lúc xong mới nhất
  const { rows } = await q(
    `SELECT t.*, COUNT(*) OVER()::int AS total FROM (${ITEM_SQL}
       WHERE o.worker_id = $1 AND o.status = ANY($3::order_status[])) t
     ORDER BY ${order.replaceAll('o.', 't.')}
     LIMIT $4 OFFSET $5`,
    [workerId, settings.commissionRate, JOB_GROUPS[group], pageSize, offset], //$1 = id thợ · $2 = tỷ lệ phí · $3 = các trạng thái của tab (JOB_GROUPS) · $4 = số đơn mỗi trang · $5 = bỏ qua bao nhiêu đơn đầu
  );
  return { items: rows.map(({ total, ...r }) => r), total: rows[0]?.total ?? 0 }; //trả các thẻ đơn (bỏ cột total) + tổng số đơn để app chia trang
}

/** Đơn của chính thợ (khoá dòng nếu forUpdate). Không phải của thợ => 404 */
async function ownJob(db, workerId, orderId, forUpdate = false) { //dùng ở đầu mọi hàm sửa đơn: đơn phải của chính thợ này, nếu không -> 404 (chống sửa đơn của thợ khác)
  const { rows } = await sql(db, `SELECT * FROM orders WHERE id = $1 AND worker_id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`, [
    orderId,
    workerId,
  ]);
  if (!rows[0]) throw new AppError(404, 'Không tìm thấy đơn'); //không có dòng = đơn không tồn tại hoặc không phải của thợ này -> 404
  return rows[0]; //trả dòng orders của đơn
}

// ===== HÀM jobDetail: CHI TIẾT 1 ĐƠN (màn Chi tiết việc) =====
// CHẠY KHI: mở màn Chi tiết việc -> GET /api/worker/orders/:id; và cuối các hàm acceptOffer, advanceStatus, addPhotos, createQuote... (sửa xong trả luôn đơn mới)
// DÙNG Ở: detail trong job.controller.js + các hàm trên
// CSDL: chỉ ĐỌC orders, users, workers (tính khoảng cách), order_photos, order_extra_quotes, payments, order_status_history, reviews
// Ngoài dữ liệu thô, máy chủ tính sẵn các cờ để app biết nút nào hiện: next_status / next_action (thanh vuốt), can_cancel,
// can_quote, can_add_photos, can_chat, needs_after_photo, needs_safety_check, has_pending_quote. App KHÔNG tự quyết các luật này
export async function jobDetail(workerId, orderId) {
  const [item] = await jobItems(workerId, [orderId]); //thẻ đơn (chỉ ra nếu đơn đứng tên thợ này, không thì 404)
  if (!item) throw new AppError(404, 'Không tìm thấy đơn'); //đơn không có / không phải của thợ này -> 404

  //đọc CÙNG LÚC 6 câu SQL (Promise.all), lần lượt:
  //  extra    = mô tả, ảnh khách gửi, lý do huỷ, lúc xác nhận an toàn (orders) + tên, SĐT, ảnh khách (users) + khoảng cách thợ - khách (workers.current_location, PostGIS ST_Distance)
  //  photos   = ảnh trước / sau khi sửa (order_photos)
  //  quotes   = các báo giá phát sinh (order_extra_quotes)
  //  payments = các lần thanh toán (payments)
  //  history  = lịch sử đổi trạng thái (order_status_history) -> mục "Diễn biến đơn"
  //  review   = đánh giá của khách (reviews)
  const [extra, photos, quotes, payments, history, review] = await Promise.all([
    q(
      `SELECT o.description, o.image_urls, o.cancel_reason, o.safety_checked_at,
              u.id AS customer_id, u.full_name, u.phone, u.avatar_url,
              ROUND((ST_Distance(w.current_location, o.location) / 1000)::numeric, 2) AS distance_km
       FROM orders o JOIN users u ON u.id = o.customer_id
       LEFT JOIN workers w ON w.user_id = $2
       WHERE o.id = $1`,
      [orderId, workerId], //$1 = id đơn, $2 = id thợ
    ),
    q('SELECT id, kind, url, created_at FROM order_photos WHERE order_id = $1 ORDER BY id', [orderId]),
    q(
      'SELECT id, description, amount, status, created_at, responded_at FROM order_extra_quotes WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    ),
    q(
      `SELECT id, amount, method, status, provider_txn_id AS transaction_code, created_at, paid_at
       FROM payments WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    ),
    q(
      `SELECT from_status, to_status AS status, note, created_at FROM order_status_history
       WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    ),
    q('SELECT rating, comment, created_at FROM reviews WHERE order_id = $1', [orderId]),
  ]);
  const x = extra.rows[0]; //dòng kết quả của câu extra
  const now = Date.now(); //bây giờ (để tính 7 ngày ẩn SĐT)
  const phoneVisible = //SĐT khách chỉ hiện khi đơn đang làm, hoặc mới xong trong 7 ngày
    OPEN_JOB_STATUSES.includes(item.status) ||
    (item.status === 'completed' && item.completed_at && now - new Date(item.completed_at).getTime() <= PHONE_VISIBLE_DAYS_AFTER * 86_400_000);
  const pendingQuote = quotes.rows.some((qq) => qq.status === 'pending'); //đang có báo giá chờ khách trả lời
  const approvedQuote = quotes.rows.some((qq) => qq.status === 'approved'); //khách đã đồng ý 1 báo giá (mỗi đơn chỉ 1 lần)
  const hasAfter = photos.rows.some((p) => p.kind === 'after'); //đã có ảnh sau khi sửa chưa (chưa có thì chưa hoàn thành được)
  const success = payments.rows.find((p) => p.status === 'success'); //lần thanh toán thành công (chưa trả thì undefined)
  const next = NEXT_STATUS[item.status] ?? null; //bước kế tiếp theo NEXT_STATUS (VD arrived -> in_progress); đã xong / đã huỷ -> null
  const total = item.total_amount; //tổng tiền đơn = giá chốt, chưa chốt thì giá công + phát sinh đã duyệt
  const commission = success ? success.amount - item.net_earning : null; //phí nền tảng của lần trả (chưa trả thì null)

  return { //gói chi tiết đơn gửi về màn Chi tiết việc:
    ...item, //mọi cột của thẻ đơn (ITEM_SQL)
    description: x.description, //mô tả sự cố khách viết (orders.description)
    image_urls: x.image_urls, //ảnh khách gửi lúc đặt đơn (orders.image_urls)
    cancel_reason: x.cancel_reason, //lý do huỷ (đơn đã huỷ)
    customer: { id: x.customer_id, full_name: x.full_name, phone: phoneVisible ? x.phone : null, avatar_url: x.avatar_url }, //thông tin khách; SĐT chỉ gửi khi phoneVisible
    distance_km: x.distance_km, //khoảng cách từ vị trí thợ tới nhà khách (km)
    history: history.rows, //Diễn biến đơn
    photos: photos.rows, //ảnh trước / sau khi sửa (order_photos)
    extra_quotes: quotes.rows, //các báo giá phát sinh (order_extra_quotes)
    payments: payments.rows, //các lần thanh toán (payments)
    review: review.rows[0] ?? null, //đánh giá của khách cho đơn (chưa có thì null)
    earning: success ? { gross_amount: success.amount, commission_amount: commission, net_amount: item.net_earning } : null, //đã trả: khách trả bao nhiêu, phí bao nhiêu, thợ nhận bao nhiêu · chưa trả: null
    estimated_earning: total - commissionOf(total), //tiền thợ ước nhận = tổng − 15%
    next_status: next, //bước tiếp theo -> app gửi lại giá trị này khi vuốt
    next_action: next ? NEXT_ACTION[next] : null, //chữ của bước tiếp theo (VD "Bắt đầu sửa chữa")
    can_cancel: ['accepted', 'on_the_way', 'arrived'].includes(item.status), //còn huỷ được: đã nhận / đang đi / đã đến (đang sửa thì không) -> app hiện nút ⋯
    cancel_requeues: ['accepted', 'on_the_way'].includes(item.status), //huỷ lúc này thì đơn quay lại tìm thợ khác (chưa tới nơi); false = huỷ là huỷ hẳn đơn
    can_quote: item.status === QUOTE_STATUS && !pendingQuote && !approvedQuote, //được gửi báo giá phát sinh: đang arrived, chưa có báo giá chờ, chưa có báo giá được đồng ý -> app hiện nút "Báo giá phát sinh"
    can_add_photos: ['arrived', 'in_progress'].includes(item.status), //được thêm ảnh: đã đến / đang sửa
    can_chat: CHAT_STATUSES.includes(item.status), //được nhắn tin với khách
    needs_after_photo: item.status === 'in_progress' && !hasAfter, //đang sửa mà chưa có ảnh sau khi sửa -> vuốt Hoàn thành sẽ bị bắt chụp ảnh
    // Đã đến nơi: tick đủ các mục an toàn điện trên app rồi mới bắt đầu sửa
    needs_safety_check: item.status === 'arrived', //đã đến nơi -> app hiện khung 4 mục an toàn điện (Safety.tsx)
    safety_checked_at: x.safety_checked_at, //lúc thợ xác nhận an toàn điện (null = chưa)
    has_pending_quote: pendingQuote, //đang có báo giá chờ khách -> app chặn vuốt "Bắt đầu sửa"
    // Số tiền khách cần trả qua app (MoMo / VNPay) sau khi thợ hoàn thành; thợ không thu tiền mặt
    amount_due: item.status === 'completed' && !item.paid ? total : null, //đã hoàn thành mà khách chưa trả -> số tiền khách cần trả; còn lại null
  };
}

// ── Cập nhật tiến độ ──────────────────────────────────────────────────────────

// HÀM advanceStatus: chuyển đơn sang bước kế tiếp (đi đường → đã đến → bắt đầu sửa → hoàn thành)
// CHẠY KHI: thợ vuốt nút ở màn Chi tiết đơn (JobDetailScreen.tsx, hàm advance → api.advance)
// DÙNG Ở: job.controller.js hàm advance, qua router.post('/orders/:id/status', job.advance)
// CSDL: ĐỌC orders, order_extra_quotes, order_photos, users | SỬA orders, workers (total_jobs) | THÊM order_status_history, notifications
export async function advanceStatus(workerId, orderId, status, safetyConfirmed = false) {
  // transaction: mọi lệnh bên trong lưu cùng lúc, lỗi ở đâu thì huỷ hết (đơn không bị đổi nửa chừng)
  await transaction(async (db, after) => {
    // ===== KHÚC 1: LẤY ĐƠN + KIỂM TRA ĐÚNG BƯỚC (đọc qua) =====
    const o = await ownJob(db, workerId, orderId, true); //(tránh tình trạng thợ A có thể sửa được đơn của thợ B) đọc đơn này từ bảng orders (kiểm tra đúng là đơn của thợ này + khoá dòng) -> o = đơn hiện tại
    if (NEXT_STATUS[o.status] !== status) { //phòng hờ, đọc qua
      // VD đơn đang accepted thì chỉ được gửi on_the_way, gửi thẳng completed là lỗi (không nhảy cóc)
      if (o.status === status) throw new AppError(409, 'Đơn đã ở trạng thái này rồi'); // VD gửi trùng 2 lần cùng một bước
      throw new AppError(400, 'Không thể chuyển sang trạng thái này ở bước hiện tại'); //VD đơn đang accepted mà gửi completed (nhảy cóc) -> 400
    }

    // ===== KHÚC 2: ĐỔI TRẠNG THÁI THEO TỪNG BƯỚC (HỌC KỸ) =====
    let total = null; // tổng tiền, chỉ có giá trị khi hoàn thành (để ghép vào thông báo cho khách)
    if (status === 'in_progress') {
      // --- Nhánh xử lý sau khi thợ chọn "Vuốt để bắt đầu sửa" (arrived → in_progress) ---
      // Báo giá phát sinh phải được khách trả lời trước khi bắt đầu sửa
      // Tìm trong order_extra_quotes xem đơn còn báo giá nào đang chờ khách (pending) không
      const { rows: pq } = await sql(db, "SELECT 1 FROM order_extra_quotes WHERE order_id = $1 AND status = 'pending' LIMIT 1", [orderId]);
      if (pq.length) throw new AppError(400, 'Báo giá phát sinh đang chờ khách trả lời'); // phòng hờ, app đã chặn trước
      if (!safetyConfirmed) throw new AppError(400, 'Hãy tick đủ các mục an toàn điện trước khi sửa'); // phòng hờ, app đã chặn trước
      // QUAN TRỌNG: Khi thợ vuốt "bắt đầu sửa", server đổi trạng thái đơn (status) trong bảng orders thành in_progress, đồng thời ghi lại giờ bắt đầu sửa (started_at) và giờ kiểm tra an toàn điện (safety_checked_at)
      await sql(
        db,
        "UPDATE orders SET status = 'in_progress', started_at = NOW(), safety_checked_at = NOW(), updated_at = NOW() WHERE id = $1",
        [orderId],
      );
    } else if (status === 'completed') {
      // --- Nhánh xử lý sau khi thợ "Vuốt để hoàn thành" (in_progress → completed) ---
      // Phải có ít nhất 1 ảnh loại 'after' (ảnh sau khi sửa) trong order_photos
      const { rows: ph } = await sql(db, "SELECT 1 FROM order_photos WHERE order_id = $1 AND kind = 'after' LIMIT 1", [orderId]);
      if (!ph.length) throw new AppError(400, 'Cần chụp ít nhất 1 ảnh sau khi sửa để hoàn thành'); // phòng hờ, app bắt chụp trước
      // 8 dòng dưới: Khi thợ vuốt "hoàn thành", server đổi trạng thái đơn (status) trong bảng orders thành completed, ghi lại giờ hoàn thành (completed_at), và chốt giá cuối khách phải trả (final_price) bằng giá dịch vụ (estimated_price) cộng tiền phát sinh khách đã đồng ý (extra_amount). Sau đó server lấy lại final_price vừa tính (RETURNING) để ghép vào thông báo cho khách, ví dụ "Đơn TN00201 đã xong, tổng tiền …"
      const { rows } = await sql(
        db,
        `UPDATE orders o SET status = 'completed', completed_at = NOW(), updated_at = NOW(),
           final_price = o.estimated_price + o.extra_amount
         WHERE o.id = $1
         RETURNING o.final_price`,
        [orderId],
      );
      total = rows[0].final_price; //giá cuối vừa chốt (VD 300000) -> ghép vào thông báo "tổng tiền ..." cho khách
      // Cộng 1 vào tổng số đơn đã làm của thợ (cột total_jobs)
      await sql(db, 'UPDATE workers SET total_jobs = total_jobs + 1, updated_at = NOW() WHERE user_id = $1', [workerId]);
    } else {
      // Nhánh else này xử lý: Khi thợ vuốt "bắt đầu di chuyển" hoặc "đã đến nơi", server chỉ đổi trạng thái đơn (status) trong bảng orders thành on_the_way hoặc arrived, và ghi lại giờ sửa đơn gần nhất (updated_at). Hai bước này không cần kiểm tra gì thêm
      await sql(db, 'UPDATE orders SET status = $2::order_status, updated_at = NOW() WHERE id = $1', [orderId, status]);
    }

    // ===== KHÚC 3: GHI LỊCH SỬ (HỌC KỸ) =====
    // Sau khi đổi trạng thái, server thêm 1 dòng vào bảng order_status_history. Dòng đó ghi: đơn nào (order_id), từ trạng thái cũ (from_status = o.status), sang trạng thái mới (to_status = status), và do ai đổi (changed_by = workerId)
    // VD: đơn TN00201, on_the_way → arrived, thợ Sáng. App khách, app thợ và admin đọc bảng này để hiện dòng thời gian của đơn
    await addHistory(db, orderId, o.status, status, workerId);

    // ===== KHÚC 4: BÁO CHO KHÁCH (đọc qua) =====
    // Lấy tên thợ để ghép vào câu thông báo, VD "<tên thợ> đang trên đường tới chỗ bạn"
    const { rows: me } = await sql(db, 'SELECT full_name FROM users WHERE id = $1', [workerId]);
    // after: chỉ chạy sau khi transaction lưu thành công, lỗi thì không báo nhầm cho khách
    after(async () => {
      // Lấy tiêu đề + nội dung thông báo theo bước (bảng CUSTOMER_TEXT ở đầu file)
      const [title, body] = CUSTOMER_TEXT[status](o, me[0].full_name, total);
      // Socket.IO báo app khách và app thợ "đơn vừa đổi" để 2 app tự tải lại
      emitOrderUpdated({ ...o, status });
      // Thêm 1 dòng vào bảng notifications cho khách + đẩy thông báo qua Socket.IO
      await notify(o.customer_id, { title, body, type: 'order', data: { order_id: o.id } });
    });
  });
  // ===== TRẢ VỀ: chi tiết đơn mới để app vẽ lại màn hình (nút vuốt chuyển sang bước tiếp) =====
  return jobDetail(workerId, orderId);
}

// HÀM cancelJob: thợ huỷ đơn đã nhận, xử lý khác nhau tuỳ đơn đang ở bước nào
// CHẠY KHI: thợ bấm "Hủy nhận việc" (chưa tới nơi) hoặc "Hủy đơn" (đã tới nơi) ở màn Chi tiết đơn (JobDetailScreen.tsx, hàm cancelJob → api.cancelJob)
// DÙNG Ở: job.controller.js hàm cancel, qua router.post('/orders/:id/cancel', job.cancel)
// CSDL: SỬA orders, order_offers, order_extra_quotes | THÊM order_status_history, notifications
export async function cancelJob(workerId, orderId, reason) {
  // transaction: mọi lệnh bên trong lưu cùng lúc, lỗi ở đâu thì huỷ hết
  // status (biến ngoài cùng) = trạng thái đơn sau khi huỷ, trả về cho app: 'matching' hoặc 'cancelled'
  const status = await transaction(async (db, after) => {
    // ===== KHÚC 1: LẤY ĐƠN (đọc qua, giống advanceStatus) =====
    // Đọc đơn trong bảng orders, kiểm tra đúng là đơn của thợ này + khoá dòng -> o = đơn hiện tại
    const o = await ownJob(db, workerId, orderId, true);

    // ===== KHÚC 2: CHƯA TỚI NƠI (accepted / on_the_way) → TRẢ ĐƠN VỀ CHỜ GHÉP (HỌC KỸ) =====
    if (['accepted', 'on_the_way'].includes(o.status)) { // nếu status của đơn trong bảng orders đang là accepted hoặc on_the_way (chưa tới nơi)
      // Chưa tới nơi: trả đơn về hàng đợi để hệ thống tìm thợ khác (không mời lại thợ này)
      // Gọi hàm requeueAfterWorkerCancel trong dispatch.service.js, hàm đó làm 4 việc:
      //   1) đánh dấu lời mời của thợ này trong bảng order_offers là đã huỷ (status = 'cancelled', cancel_reason = lý do)
      //   2) trả đơn trong bảng orders về chờ ghép: bỏ thợ (worker_id = NULL), đổi trạng thái (status = 'matching'), xoá giờ nhận (accepted_at = NULL)
      //   3) thêm 1 dòng vào order_status_history (từ trạng thái cũ sang matching, ghi chú "Thợ huỷ nhận đơn: lý do")
      //   4) báo khách "Hệ thống đang tìm thợ khác cho bạn"
      // VD Sáng nhận đơn TN00201 rồi huỷ khi đang đi đường: đơn quay về matching, bộ ghép tìm thợ khác,
      // không mời lại Sáng (đã có dòng trong order_offers), mốc 15 phút tính lại từ dòng history mới
      await dispatch.requeueAfterWorkerCancel(db, after, o, workerId, reason);
      return 'matching'; //trạng thái đơn sau khi huỷ = matching (chờ ghép thợ khác)
    }

    // ===== KHÚC 3: ĐÃ TỚI NƠI (arrived) → HUỶ HẲN ĐƠN (HỌC KỸ) =====
    if (o.status === 'arrived') {
      // Bảng orders: đổi trạng thái (status = 'cancelled'), ghi giờ huỷ (cancelled_at), người huỷ (cancelled_by = thợ), lý do (cancel_reason)
      await sql(
        db,
        `UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3, updated_at = NOW()
         WHERE id = $1`,
        [orderId, workerId, reason],
      );
      // Thêm 1 dòng vào order_status_history (từ arrived sang cancelled, ghi chú "Thợ huỷ: lý do")
      await addHistory(db, orderId, o.status, 'cancelled', workerId, `Thợ huỷ: ${reason}`);
      // Bảng order_offers: đánh dấu lời mời của thợ này cho đơn này là đã huỷ (status = 'cancelled'), ghi lý do (cancel_reason), giờ (responded_at)
      // → lần huỷ này bị tính là "tự huỷ" (u) khi bộ ghép tính điểm P trong 30 ngày
      await sql(
        db,
        "UPDATE order_offers SET status = 'cancelled', cancel_reason = $3, responded_at = NOW() WHERE order_id = $1 AND worker_id = $2",
        [orderId, workerId, reason],
      );
      // Bảng order_extra_quotes: báo giá phát sinh nào còn đang chờ khách (pending) thì huỷ luôn (status = 'cancelled')
      await sql(db, "UPDATE order_extra_quotes SET status = 'cancelled', responded_at = NOW() WHERE order_id = $1 AND status = 'pending'", [orderId]);
      // after: lưu CSDL xong mới báo, lỗi thì không báo nhầm
      after(async () => {
        // Socket.IO báo app khách và app thợ "đơn vừa đổi" để 2 app tự tải lại
        emitOrderUpdated({ ...o, status: 'cancelled' });
        // Thêm 1 dòng vào bảng notifications cho khách: "Thợ đã huỷ đơn TN00201: lý do"
        await notify(o.customer_id, { title: 'Đơn đã bị huỷ', body: `Thợ đã huỷ đơn ${o.code}: ${reason}`, type: 'order', data: { order_id: o.id } });
      });
      return 'cancelled'; //trạng thái đơn sau khi huỷ = cancelled (huỷ hẳn)
    }

    // ===== KHÚC 4: ĐANG SỬA HOẶC ĐÃ XONG → KHÔNG CHO HUỶ (đọc qua) =====
    // Phòng hờ: app chỉ hiện nút huỷ khi đơn còn huỷ được (can_cancel), chỉ gặp khi gọi thẳng API
    if (o.status === 'in_progress') throw new AppError(400, 'Đang sửa thì không huỷ được');
    throw new AppError(400, 'Đơn không còn huỷ được'); //completed / cancelled -> không huỷ được
  });
  // Trả về cho app: id đơn + trạng thái sau khi huỷ ('matching' hoặc 'cancelled')
  return { id: orderId, status };
}

// ── Ảnh trước / sau ───────────────────────────────────────────────────────────

// ===== HÀM addPhotos: THÊM ẢNH TRƯỚC / SAU KHI SỬA =====
// CHẠY KHI: thợ chọn ảnh ở màn Chi tiết việc (ảnh đã tải lên /api/uploads trước) -> POST /api/worker/orders/:id/photos { kind, urls }
// DÙNG Ở: addPhotos trong job.controller.js
// CSDL: ĐỌC orders, đếm order_photos · THÊM order_photos (order_id, kind 'before' | 'after', url) mỗi ảnh 1 dòng
export async function addPhotos(workerId, orderId, kind, urls) {
  await transaction(async (db) => { //mọi lệnh bên dưới chạy chung 1 transaction (lỗi giữa chừng thì huỷ hết)
    const o = await ownJob(db, workerId, orderId, true); //đơn phải của thợ này (không thì 404), khoá dòng đơn trong lúc thêm ảnh
    if (!PHOTO_STATUSES[kind].includes(o.status)) { //phòng hờ, demo không gặp: app chỉ hiện ô thêm ảnh đúng bước (can_add_photos)
      throw new AppError(400, `Chưa thể thêm ảnh ${kind === 'before' ? 'trước khi sửa' : 'sau khi sửa'} ở bước này`);
    }
    const { rows } = await sql(db, 'SELECT COUNT(*)::int AS n FROM order_photos WHERE order_id = $1 AND kind = $2', [orderId, kind]); //đếm số ảnh loại này đã có (order_photos.kind = 'before' hoặc 'after')
    if (rows[0].n + urls.length > MAX_PHOTOS_PER_KIND) throw new AppError(400, `Tối đa ${MAX_PHOTOS_PER_KIND} ảnh mỗi loại`); //phòng hờ, demo không gặp: app chỉ cho chọn số ảnh còn thiếu
    for (const url of urls) { //lần lượt từng đường dẫn ảnh:
      await sql(db, 'INSERT INTO order_photos (order_id, kind, url) VALUES ($1, $2, $3)', [orderId, kind, url]); //THÊM 1 dòng order_photos
    }
  });
  return jobDetail(workerId, orderId); //trả chi tiết đơn mới -> app hiện ảnh vừa thêm
}

// ===== HÀM deletePhoto: XOÁ 1 ẢNH =====
// CHẠY KHI: bấm dấu x trên ảnh ở màn Chi tiết việc -> DELETE /api/worker/orders/:id/photos/:photoId
// CSDL: XOÁ 1 dòng order_photos. Đơn đã xong / đã huỷ thì không xoá được (phòng hờ, app không hiện nút xoá lúc đó)
export async function deletePhoto(workerId, orderId, photoId) {
  const o = await ownJob(pool, workerId, orderId); //đơn phải của thợ này (không thì 404)
  if (['completed', 'cancelled'].includes(o.status)) throw new AppError(400, 'Đơn đã đóng, không xoá được ảnh'); //phòng hờ, demo không gặp: đơn đã xong / đã huỷ thì không cho xoá ảnh
  const { rowCount } = await q('DELETE FROM order_photos WHERE id = $1 AND order_id = $2', [photoId, orderId]); //XOÁ dòng ảnh (đúng ảnh đó của đúng đơn đó); rowCount = số dòng đã xoá
  if (!rowCount) throw new AppError(404, 'Không tìm thấy ảnh'); //không xoá được dòng nào -> ảnh không có -> 404
  return jobDetail(workerId, orderId); //trả chi tiết đơn mới -> ảnh biến mất trên app
}

// ── Báo giá phát sinh (khách đồng ý / từ chối trên app khách) ─────────────────

// ===== HÀM createQuote: THỢ GỬI BÁO GIÁ PHÁT SINH =====
// CHẠY KHI: bấm "Gửi báo giá" ở QuoteSheet.tsx -> POST /api/worker/orders/:id/extra-quotes { description, amount }
// DÙNG Ở: createQuote trong job.controller.js (controller đã kiểm tra nội dung 3–500 ký tự, số tiền 1.000đ–50 triệu)
// CSDL: ĐỌC orders, order_extra_quotes · THÊM order_extra_quotes (order_id, description, amount; status mặc định pending)
// Sau khi lưu: báo khách (order:updated + thông báo "Thợ gửi báo giá phát sinh"). Khách đồng ý / từ chối là code app khách (Thành)
// 3 lần kiểm tra dưới là phòng hờ, demo không gặp: app chỉ hiện nút báo giá khi can_quote = true
export async function createQuote(workerId, orderId, description, amount) {
  await transaction(async (db, after) => { //chạy chung 1 transaction; after(...) = việc làm SAU khi lưu xong
    const o = await ownJob(db, workerId, orderId, true); //đơn phải của thợ này, khoá dòng đơn
    if (o.status !== QUOTE_STATUS) { //đơn phải đang arrived (đã đến nơi, chưa bắt đầu sửa)
      if (['accepted', 'on_the_way'].includes(o.status)) throw new AppError(400, 'Hãy đến nơi xem hiện trạng rồi mới báo giá phát sinh'); //chưa tới nơi -> báo phải đến nơi xem hiện trạng trước
      throw new AppError(400, 'Chỉ báo giá phát sinh được trước khi bắt đầu sửa'); //đang sửa / đã xong -> báo hết lúc báo giá
    }
    const { rows: qs } = await sql(db, "SELECT status FROM order_extra_quotes WHERE order_id = $1 AND status IN ('pending', 'approved')", [orderId]); //lấy các báo giá đang chờ hoặc đã được đồng ý của đơn
    if (qs.some((x) => x.status === 'pending')) throw new AppError(400, 'Đang có 1 báo giá chờ khách trả lời'); //đang có 1 báo giá chờ khách -> không gửi thêm
    if (qs.length) throw new AppError(400, 'Khách đã đồng ý 1 báo giá phát sinh cho đơn này'); //khách đã đồng ý 1 báo giá rồi -> mỗi đơn tối đa 1 lần phát sinh
    const { rows } = await sql(
      db,
      'INSERT INTO order_extra_quotes (order_id, description, amount) VALUES ($1, $2, $3) RETURNING id',
      [orderId, description, amount], //THÊM 1 dòng order_extra_quotes (status mặc định 'pending' = chờ khách), lấy lại id
    );
    after(async () => { //lưu xong mới báo khách:
      emitOrderUpdated(o); //Socket.IO 'order:updated' -> app khách tải lại đơn, thấy báo giá mới
      await notify(o.customer_id, { //THÊM 1 dòng notifications cho khách + gửi 'notification:new'
        title: 'Thợ gửi báo giá phát sinh',
        body: `${description} · ${money(amount)}. Vui lòng xác nhận để thợ bắt đầu sửa.`,
        type: 'quote',
        data: { order_id: o.id, quote_id: rows[0].id },
      });
    });
  });
  return jobDetail(workerId, orderId); //trả chi tiết đơn mới -> app thợ hiện báo giá "Chờ khách"
}

// ===== HÀM cancelQuote: THỢ RÚT LẠI BÁO GIÁ ĐANG CHỜ =====
// CHẠY KHI: bấm "Rút lại" trên báo giá đang chờ ở màn Chi tiết việc -> POST /api/worker/orders/:id/extra-quotes/:quoteId/cancel
// CSDL: SỬA order_extra_quotes.status = 'cancelled', responded_at = NOW() · báo khách "Thợ đã rút lại báo giá phát sinh"
// Khách vừa trả lời đúng lúc đó thì báo "Khách đã trả lời báo giá này" (hiếm)
export async function cancelQuote(workerId, orderId, quoteId) {
  await transaction(async (db, after) => { //chạy chung 1 transaction
    const o = await ownJob(db, workerId, orderId, true); //đơn phải của thợ này, khoá dòng đơn
    const { rows } = await sql(db, 'SELECT id, status, description FROM order_extra_quotes WHERE id = $1 AND order_id = $2 FOR UPDATE', [ //lấy báo giá đó và khoá dòng (để khách không trả lời đúng lúc thợ rút)
      quoteId,
      orderId,
    ]);
    const quote = rows[0]; //báo giá (không có thì undefined)
    if (!quote) throw new AppError(404, 'Không tìm thấy báo giá'); //không có -> 404
    if (quote.status !== 'pending') throw new AppError(400, 'Khách đã trả lời báo giá này'); //khách vừa đồng ý / từ chối rồi -> không rút được (hiếm)
    await sql(db, "UPDATE order_extra_quotes SET status = 'cancelled', responded_at = NOW() WHERE id = $1", [quoteId]); //SỬA báo giá thành 'cancelled' (đã rút)
    after(async () => { //lưu xong mới báo khách:
      emitOrderUpdated(o); //báo app khách tải lại đơn (báo giá biến mất)
      await notify(o.customer_id, { //thông báo cho khách "Thợ đã rút lại báo giá phát sinh"
        title: 'Thợ đã rút lại báo giá phát sinh',
        body: `Đơn ${o.code}: ${quote.description}`,
        type: 'quote',
        data: { order_id: o.id, quote_id: quote.id },
      });
    });
  });
  return jobDetail(workerId, orderId); //trả chi tiết đơn mới
}
