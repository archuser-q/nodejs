/**
 * Ghép thợ cho đơn (chạy ngầm ở backend, app không hiện điểm hay thứ tự của thợ).
 *
 * Đơn đang tìm thợ (status 'matching') -> lọc thợ phù hợp -> chấm điểm -> mời thợ điểm cao nhất, cho 60 giây.
 * Thợ bỏ qua / hết 60 giây / nhận rồi huỷ khi chưa tới nơi -> loại thợ đó, mời thợ điểm cao nhất còn lại.
 * Quá 15 phút kể từ lúc bắt đầu tìm thợ mà chưa có thợ nhận -> huỷ đơn, báo khách.
 */
import { pool, sql } from '../../config/db.js';
import { AppError } from '../../utils/AppError.js';
import { transaction } from '../../utils/tx.js';
import { money } from '../../utils/vn.js';
import { emitToUser } from '../../realtime/socket.js';
import { addHistory } from '../customer/common.js';
import { emitOrderUpdated, notify } from '../shared/notify.service.js';
import { findCandidates } from './candidate.js';
import { rankCandidates } from '../../algorithms/scoring.js';
import { commissionOf, OPEN_JOB_STATUSES } from '../worker/state.js';

export const OFFER_SECONDS = 60; // thời gian thợ trả lời lời mời · muốn đổi thời gian trả lời lời mời thì sửa số này (app đếm ngược theo expires_in_seconds máy chủ tính sẵn, không cần sửa app)
export const MAX_WAIT_MINUTES = 15; // chờ thợ tối đa rồi huỷ đơn · cancelOverdue dùng

//báo từng thợ có lời mời vừa bị đóng (hết giờ / khách huỷ / thợ tắt nhận đơn) -> app thợ đóng cửa sổ lời mời. Không đụng CSDL
const emitOfferClosed = (rows) => {
  for (const r of rows) emitToUser(Number(r.worker_id), 'offer:closed', { offer_id: Number(r.id), order_id: Number(r.order_id) }); //mỗi lời mời vừa đóng: gửi 'offer:closed' tới app của thợ đó (useRealtime.ts nhận -> đóng OfferModal)
};

// ── 1 nhịp ghép: lọc -> chấm điểm -> mời ───────────────────────────────────────

/** Đơn đang chờ ghép: 'matching', chưa có thợ, không còn lời mời nào đang chờ thợ trả lời */
async function loadWaiting(db) {
  const { rows } = await sql( //câu SQL dưới: đơn matching, chưa có thợ, không có lời mời đang chờ; xếp theo id (đặt trước đứng trước); khoá các đơn này, đơn nào đang bị khoá thì bỏ qua (SKIP LOCKED)
    db,
    `SELECT o.id, o.code, o.customer_id, o.estimated_price, s.name AS service_name
     FROM orders o JOIN services s ON s.id = o.service_id
     WHERE o.status = 'matching' AND o.worker_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM order_offers f WHERE f.order_id = o.id AND f.status = 'offered')
     ORDER BY o.id
     FOR UPDATE OF o SKIP LOCKED`,
  );
  return rows; //danh sách đơn cần ghép
}

/** Gửi lời mời 60 giây cho thợ sw */
async function sendOffer(db, after, order, sw) {
  const { rows } = await sql(
    db,
    `INSERT INTO order_offers (order_id, worker_id, distance_km, expires_at)
     VALUES ($1, $2, $3, NOW() + make_interval(secs => $4))
     RETURNING id, expires_at`,
    [order.id, sw.id, (sw.distance_m / 1000).toFixed(3), OFFER_SECONDS], //THÊM 1 dòng order_offers: đơn, thợ, khoảng cách (km), hết hạn = bây giờ + 60 giây; status mặc định 'offered'
  );
  const offer = rows[0]; //lời mời vừa tạo (id, expires_at)
  after(async () => { //lưu xong mới báo thợ:
    const price = Number(order.estimated_price); //giá tạm tính của đơn
    await notify(sw.id, { //THÊM 1 dòng notifications cho thợ, VD "Đơn mới: Sửa ổ cắm · 2.3 km · thực nhận ~127.500đ"
      title: `Đơn mới: ${order.service_name}`,
      body: `${(sw.distance_m / 1000).toFixed(1)} km · thực nhận ~${money(price - commissionOf(price))}`,
      type: 'offer',
      data: { order_id: order.id, offer_id: offer.id },
    });
    emitToUser(sw.id, 'offer:new', { offer_id: offer.id, order_id: order.id, expires_at: offer.expires_at }); //gửi 'offer:new' -> app thợ (useRealtime.ts) tải lời mời -> hiện OfferModal đếm ngược
  });
}

/**
 * Một lượt ghép: xét các đơn đang chờ theo thứ tự đặt (đặt trước xét trước).
 * Mỗi đơn: lọc thợ phù hợp -> chấm điểm -> mời thợ điểm cao nhất chưa được mời trong lượt này.
 * Đơn chưa có thợ thì xét lại ở nhịp sau.
 */
// ===== HÀM runRound: 1 LƯỢT GHÉP (lọc -> chấm điểm -> mời) =====
// CHẠY KHI: tự chạy mỗi 2 giây, hàm tick trong dispatcher.js gọi (bước 2), không ai bấm gì
// CSDL: ĐỌC orders (đơn đang chờ), workers + order_offers (lọc, chấm điểm) · THÊM order_offers: 1 dòng lời mời cho thợ được chọn
// CẦN HỌC: vòng for (mỗi đơn: lọc + chấm điểm -> chọn thợ cao nhất -> gửi lời mời)
export async function runRound() {
  return transaction(async (db, after) => { //transaction: cả lượt lưu cùng nhau, lỗi giữa chừng thì huỷ hết (phòng hờ, không cần học)
    const orders = await loadWaiting(db); //1. gọi loadWaiting ở trên: đơn 'matching', chưa có thợ, không có lời mời đang chờ; đặt trước đứng trước (hiểu đơn giản là lấy tất cả các đơn hiện tại trong chu kỳ mà vẫn đang cần mời thợ (có thể là chưa được ghép với thợ nào hoặc đã ghép nhưng thợ bỏ qua hoặc chưa đến nơi thì thợ đã hủy), rồi gán chúng vào biến orders, đặt trước đứng trước)
    const taken = new Set(); //thợ đã được mời trong lượt này (phòng hờ, không cần học: findCandidates vốn đã bỏ thợ đang giữ lời mời)
    let assigned = 0; //đếm số đơn đã mời, chỉ dùng cho kiểm thử (chỉ đọc qua)
    for (const order of orders) { //2. xét lần lượt từng đơn, đơn đặt trước xét trước
      const ranked = rankCandidates(await findCandidates(db, order.id)); //findCandidates (candidate.js) = LỌC ra danh sách thợ phù hợp với đơn · rankCandidates (algorithms/scoring.js) = tính điểm S cho từng thợ trong danh sách đó, rồi xếp từ cao xuống thấp. Nếu bằng điểm thì thợ gần hơn đứng trước, vẫn bằng nữa thì thợ có id nhỏ hơn đứng trước
      const best = ranked.find((c) => !taken.has(Number(c.id))); //chọn thợ đứng đầu danh sách trong ranked, tức điểm điểm cao nhất
      if (!best) continue; //không có thợ nào phù hợp -> bỏ qua đơn này, 2 giây sau xét lại
      taken.add(Number(best.id)); //(phòng hờ, không cần học)
      await sendOffer(db, after, order, best); //3. (hiểu đơn giản là hàm này gửi lời mời cho thợ được chọn) gọi sendOffer ở trên: THÊM 1 dòng order_offers (hạn 60 giây) + báo app thợ "Đơn mới" qua Socket.IO
      assigned += 1; //(chỉ để đếm, không cần học)
    }
    return { orders: orders.length, assigned }; //(tick không dùng kết quả này, đọc qua)
  });
}

// ── Hết giờ, quá hạn ──────────────────────────────────────────────────────────

/** Lời mời quá 60 giây chưa trả lời -> expired; đơn được xét lại ngay ở nhịp này */
export async function expireOffers() {
  const { rows } = await sql( //câu SQL dưới: lời mời đang chờ mà đã quá giờ -> SỬA status = 'expired', lấy lại các dòng vừa đổi
    pool,
    `UPDATE order_offers SET status = 'expired', responded_at = NOW()
     WHERE status = 'offered' AND expires_at <= NOW()
     RETURNING id, order_id, worker_id`,
  );
  emitOfferClosed(rows); //báo các thợ đó đóng cửa sổ lời mời
  return rows.length; //số lời mời vừa hết hạn
}

/** Đơn chờ quá 15 phút (tính từ lần gần nhất bắt đầu tìm thợ) mà chưa có thợ nhận -> huỷ, báo khách */
export async function cancelOverdue() {
  return transaction(async (db, after) => { //chạy chung 1 transaction
    const { rows } = await sql(
      db,
      `SELECT o.id, o.code, o.customer_id FROM orders o
       WHERE o.status = 'matching' AND o.worker_id IS NULL
         AND (SELECT MAX(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'matching')
             <= NOW() - make_interval(mins => $1)
       FOR UPDATE OF o SKIP LOCKED`,
      [MAX_WAIT_MINUTES], //đọc đơn matching chưa có thợ mà lần gần nhất chuyển sang matching (order_status_history) đã quá 15 phút; khoá đơn
    );
    const reason = 'Hệ thống: chưa tìm được thợ phù hợp trong thời gian chờ'; //lý do huỷ ghi vào orders.cancel_reason
    for (const o of rows) { //mỗi đơn quá hạn:
      await sql(db, "UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = $2, updated_at = NOW() WHERE id = $1", [ //SỬA orders: huỷ đơn, ghi giờ huỷ + lý do (cancelled_by để trống = hệ thống huỷ)
        o.id,
        reason,
      ]);
      await addHistory(db, o.id, 'matching', 'cancelled', null, reason); //THÊM 1 dòng order_status_history matching -> cancelled
      const closed = await closeOrderOffers(db, o.id); //đóng lời mời còn chờ của đơn (hàm closeOrderOffers ở dưới)
      after(async () => { //lưu xong mới báo:
        emitOfferClosed(closed); //thợ đang có lời mời của đơn này -> đóng cửa sổ
        emitOrderUpdated({ ...o, status: 'cancelled', worker_id: null }); //app khách tải lại đơn (thấy đã huỷ)
        await notify(o.customer_id, { //thông báo "Chưa tìm được thợ" cho khách
          title: 'Chưa tìm được thợ',
          body: `Rất tiếc, đơn ${o.code} chưa có thợ phù hợp nhận. Bạn vui lòng đặt lại sau ít phút.`,
          type: 'order',
          data: { order_id: o.id },
        });
      });
    }
    return rows.length; //số đơn vừa huỷ
  });
}

/**
 * Đóng các lời mời đang chờ của 1 đơn (đơn bị huỷ / đã có thợ). Trả về các dòng đã đóng để báo offer:closed.
 * Dùng chung cho khách huỷ, admin huỷ, hệ thống huỷ.
 */
export async function closeOrderOffers(db, orderId) {
  const { rows } = await sql(
    db,
    `UPDATE order_offers SET status = 'closed', responded_at = NOW()
     WHERE order_id = $1 AND status = 'offered' RETURNING id, order_id, worker_id`,
    [orderId], //SỬA mọi lời mời đang chờ của đơn thành 'closed', lấy lại các dòng đó
  );
  return rows; //các lời mời vừa đóng (hàm gọi dùng để gửi 'offer:closed')
}

// ── Thợ trả lời lời mời ───────────────────────────────────────────────────────

/** Thợ bấm Nhận. Ai bấm trước (khoá dòng đơn) người đó được. Trả về id đơn. */
// ===== HÀM acceptOffer: THỢ NHẬN ĐƠN (phần nhận đơn thật) =====
// CHẠY KHI: thợ bấm "Nhận đơn" -> POST /api/worker/offers/:offerId/accept · DÙNG Ở: acceptOffer trong services/worker/job.service.js
// CSDL: SỬA orders (gắn thợ, 'accepted') · THÊM order_status_history · SỬA order_offers ('accepted')
// CẦN HỌC: PHẦN 2 (nhận đơn) và PHẦN 3 (báo khách) ở cuối hàm
export async function acceptOffer(workerId, offerId) {
  const outcome = await transaction(async (db, after) => { //các bước dưới lưu cùng nhau, lỗi thì huỷ hết · after(...) = việc chỉ làm khi đã lưu xong
    // ----- PHẦN 1: KIỂM TRA (chống hack / chỉ gặp khi bấm trùng lúc, đọc qua thôi) -----
    const { rows: found } = await sql(db, 'SELECT order_id FROM order_offers WHERE id = $1 AND worker_id = $2', [offerId, workerId]); //tìm lời mời của đúng thợ này
    if (!found[0]) throw new AppError(404, 'Không tìm thấy lời mời nhận đơn'); //(chống hack) id lời mời giả / không phải của thợ này

    // Khoá đơn trước rồi mới khoá lời mời (cùng thứ tự với luồng huỷ) để tránh deadlock
    const { rows: orows } = await sql(db, 'SELECT id, code, status, worker_id, customer_id FROM orders WHERE id = $1 FOR UPDATE', [ //(không cần học) đọc + khoá dòng đơn tới khi lưu xong
      found[0].order_id,
    ]);
    const order = orows[0]; //đơn (đã khoá)
    const { rows: frows } = await sql(db, 'SELECT status, expires_at <= NOW() AS is_expired FROM order_offers WHERE id = $1 FOR UPDATE', [ //(không cần học) đọc + khoá dòng lời mời
      offerId,
    ]);
    const offer = frows[0]; //lời mời (đã khoá): status + đã quá giờ chưa

    if (offer.status !== 'offered') return { error: [409, 'Lời mời này đã hết hiệu lực'] }; //(hiếm: bấm đúng lúc lời mời vừa bị đóng) -> app hiện hộp "Không kịp rồi"
    if (offer.is_expired) { //(hiếm: bấm đúng giây cuối) quá 60 giây -> đánh dấu 'expired', báo lỗi
      await sql(db, "UPDATE order_offers SET status = 'expired', responded_at = NOW() WHERE id = $1", [offerId]); //SỬA lời mời -> 'expired'
      return { error: [409, 'Đã hết thời gian nhận đơn'] }; //trả lỗi ra ngoài (không throw để việc SỬA ở trên vẫn được lưu)
    }
    if (order.status !== 'matching' || order.worker_id) { //(hiếm: khách huỷ đúng lúc thợ bấm) đơn không còn tìm thợ -> đóng lời mời, báo lỗi
      await sql(db, "UPDATE order_offers SET status = 'closed', responded_at = NOW() WHERE id = $1", [offerId]); //SỬA lời mời -> 'closed'
      return { error: [409, 'Đơn đã có thợ khác nhận hoặc khách đã huỷ'] }; //trả lỗi ra ngoài, giống trên
    }
    const { rows: busy } = await sql(db, 'SELECT 1 FROM orders WHERE worker_id = $1 AND status = ANY($2::order_status[])', [ //(chống hack) thợ đang có việc chưa xong?
      workerId,
      OPEN_JOB_STATUSES,
    ]);
    if (busy.length) throw new AppError(409, 'Bạn đang có việc chưa xong, hãy hoàn thành trước khi nhận đơn mới'); //(chống hack) bộ ghép không mời thợ đang bận nên app không bao giờ tới đây

    // ----- PHẦN 2: NHẬN ĐƠN (CẦN HỌC) -----
    await sql(db, "UPDATE orders SET worker_id = $2, status = 'accepted', accepted_at = NOW(), updated_at = NOW() WHERE id = $1", [ //SỬA orders: dòng của đơn này · worker_id = thợ vừa nhận, status = 'accepted' (đã nhận), accepted_at = bây giờ
      order.id,
      workerId,
    ]);
    await addHistory(db, order.id, 'matching', 'accepted', workerId, 'Thợ nhận đơn'); //THÊM 1 dòng order_status_history: đơn từ 'matching' (đang tìm thợ) -> 'accepted', ghi chú "Thợ nhận đơn"
    await sql(db, "UPDATE order_offers SET status = 'accepted', responded_at = NOW() WHERE id = $1", [offerId]); //SỬA order_offers: lời mời này -> 'accepted', responded_at = bây giờ
    const { rows: me } = await sql(db, 'SELECT full_name FROM users WHERE id = $1', [workerId]); //đọc họ tên thợ để ghi vào thông báo cho khách

    // ----- PHẦN 3: BÁO KHÁCH (CẦN BIẾT), chỉ chạy sau khi đã lưu xong -----
    after(async () => { //lưu xong mới báo khách:
      emitOrderUpdated({ ...order, worker_id: workerId, status: 'accepted' }); //báo app khách qua Socket.IO: đơn đã có thợ (màn theo dõi đơn của khách đổi ngay)
      await notify(order.customer_id, { //THÊM thông báo cho khách: "Thợ đã nhận đơn" · ví dụ "Nguyễn Quang Sáng đã nhận đơn TN00168"
        title: 'Thợ đã nhận đơn',
        body: `${me[0].full_name} đã nhận đơn ${order.code}`,
        type: 'order',
        data: { order_id: order.id },
      });
    });
    return { orderId: order.id }; //trả id đơn
  });
  if (outcome.error) throw new AppError(...outcome.error); //(không cần học) gặp lỗi ở PHẦN 1 -> báo lỗi 409 về app (sau khi đã lưu việc đóng lời mời)
  return outcome.orderId; //trả id đơn cho job.service.js để đọc chi tiết việc
}

/** Thợ bấm Bỏ qua: nhịp kế tiếp mời thợ khác (không mời lại thợ này) */
export async function rejectOffer(workerId, offerId) {
  const { rows } = await sql(
    pool,
    `UPDATE order_offers SET status = 'rejected', responded_at = NOW()
     WHERE id = $1 AND worker_id = $2 AND status = 'offered' RETURNING id`, //SỬA order_offers: lời mời này ($1) của đúng thợ này ($2), đang chờ trả lời -> status = 'rejected' (bỏ qua), responded_at = bây giờ
    [offerId, workerId], //$1 = id lời mời, $2 = id thợ
  );
  if (!rows.length) { //(phòng hờ)
    const { rows: exists } = await sql(pool, 'SELECT 1 FROM order_offers WHERE id = $1 AND worker_id = $2', [offerId, workerId]); //không đổi được dòng nào -> xem lời mời có tồn tại (của thợ này) không
    if (!exists.length) throw new AppError(404, 'Không tìm thấy lời mời nhận đơn'); //không có -> 404
    // đã hết giờ / đơn đã có người nhận: coi như đã bỏ qua
  }
}

/** Thợ tắt nhận đơn (hoặc bị bỏ duyệt): đóng lời mời đang chờ của thợ để đơn chuyển cho thợ khác ngay */
export async function closeWorkerOffers(db, after, workerId) {
  const { rows } = await sql( //câu SQL dưới: mọi lời mời đang chờ của thợ này -> 'closed', lấy lại các dòng đó
    db,
    `UPDATE order_offers SET status = 'closed', responded_at = NOW()
     WHERE worker_id = $1 AND status = 'offered' RETURNING id, order_id, worker_id`,
    [workerId],
  );
  after(() => emitOfferClosed(rows)); //lưu xong mới báo app thợ đóng cửa sổ lời mời
}

/** Thợ huỷ khi chưa tới nơi: đơn quay lại tìm thợ khác (không mời lại thợ này), có thêm 15 phút chờ */
// HÀM requeueAfterWorkerCancel: trả đơn về chờ ghép sau khi thợ huỷ lúc chưa tới nơi
// CHẠY KHI: thợ bấm "Hủy nhận việc" khi đơn đang accepted hoặc on_the_way
// DÙNG Ở: cancelJob trong job.service.js (khúc 2)
// CSDL: SỬA order_offers, orders | THÊM order_status_history, notifications
export async function requeueAfterWorkerCancel(db, after, order, workerId, reason) {
  // Bảng order_offers: đánh dấu lời mời của thợ này cho đơn này là đã huỷ (status = 'cancelled'), ghi lý do (cancel_reason), giờ (responded_at)
  // → dòng này vẫn còn trong bảng nên bộ ghép không mời lại thợ này cho đơn này, và bị tính là "tự huỷ" (u) khi tính điểm P
  await sql(
    db,
    "UPDATE order_offers SET status = 'cancelled', cancel_reason = $3, responded_at = NOW() WHERE order_id = $1 AND worker_id = $2",
    [order.id, workerId, reason],
  );
  // Bảng orders: bỏ thợ khỏi đơn (worker_id = NULL), đổi trạng thái về chờ ghép (status = 'matching'), xoá giờ nhận (accepted_at = NULL)
  // → lần tick sau, bộ ghép (loadWaiting) thấy đơn này đang matching, chưa có thợ, nên tìm thợ khác
  await sql(db, "UPDATE orders SET worker_id = NULL, status = 'matching', accepted_at = NULL, updated_at = NOW() WHERE id = $1", [order.id]);
  // Thêm 1 dòng vào order_status_history (từ trạng thái cũ sang matching, ghi chú "Thợ huỷ nhận đơn: lý do")
  // → dòng mới này là mốc để cancelOverdue đếm lại 15 phút từ đầu
  // VD Sáng huỷ đơn TN00201 lúc 10:08 khi đang đi đường: thêm dòng (on_the_way → matching, 10:08), đơn chờ tối đa tới 10:23
  await addHistory(db, order.id, order.status, 'matching', workerId, `Thợ huỷ nhận đơn: ${reason}`);
  // after: lưu CSDL xong mới báo, lỗi thì không báo nhầm
  after(async () => {
    // Socket.IO báo app khách "đơn vừa đổi" để app khách tự tải lại (đơn đã bỏ thợ nên hàm này chỉ báo khách)
    emitOrderUpdated({ ...order, status: 'matching', worker_id: null });
    // Socket.IO báo riêng app thợ vừa huỷ để app thợ tải lại danh sách đơn
    emitToUser(workerId, 'order:updated', { order_id: Number(order.id), status: 'matching' });
    // Thêm 1 dòng vào bảng notifications cho khách: "Đơn TN00201: thợ không thể đến (lý do). Hệ thống đang tìm thợ khác cho bạn."
    await notify(order.customer_id, {
      title: 'Thợ đã huỷ nhận đơn',
      body: `Đơn ${order.code}: thợ không thể đến (${reason}). Hệ thống đang tìm thợ khác cho bạn.`,
      type: 'order',
      data: { order_id: order.id },
    });
  });
}