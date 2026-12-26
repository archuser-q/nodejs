/*
TÓM TẮT FILE profile.service.js (backend, nghiệp vụ hồ sơ thợ). Các hàm chính, theo màn hình:
- Hoàn thiện hồ sơ / mọi màn cần hồ sơ: me (đọc hồ sơ đầy đủ), submitVerification (nộp hồ sơ cho admin)
- Thông tin cá nhân: updateProfile (lưu họ tên, SĐT, ảnh, kinh nghiệm, giới thiệu)
- Nhóm dịch vụ: setSkills (lưu nhóm đã chọn), catalogServices (danh sách dịch vụ của từng nhóm)
- Giấy tờ xác minh: addDocument (lưu ảnh), deleteDocument (xoá ảnh)
- Ví: setBank (lưu tài khoản ngân hàng)
- Trang chủ: home (gom dữ liệu), setAvailability (bật/tắt nhận đơn), updateLocation (lưu vị trí)
Các hàm nhỏ phía trên (getWorker, skillsOf, documentsOf, onboardingOf...) là phần dùng chung, mỗi hàm có ghi "Dùng ở".
Mỗi hàm chính có 4 dòng: HÀM ... (làm gì) / CHẠY KHI / DÙNG Ở / CSDL (đọc, thêm, sửa, xoá bảng nào, cột nào).
*/
/**
 * App thợ: hồ sơ, nhóm dịch vụ, giấy tờ xác minh, tài khoản ngân hàng, bật/tắt nhận đơn, vị trí, trang chủ.
 *
 * Giấy tờ: 3 ảnh bắt buộc (CCCD 2 mặt, chân dung) + chứng chỉ không bắt buộc (tối đa 5).
 *  - Hồ sơ chưa duyệt: thêm / thay / xoá ảnh tuỳ ý (đang chờ duyệt mà xoá ảnh bắt buộc thì phải gửi lại hồ sơ).
 *  - Hồ sơ đã duyệt: vẫn gửi được ảnh mới; ảnh cũ còn hiệu lực tới khi admin duyệt ảnh mới (ảnh cũ bị xoá).
 *    Ảnh bắt buộc đã duyệt chỉ thay được, không xoá được (xoá đi thì hồ sơ mất điều kiện duyệt).
 */
import { pool, q, sql } from '../../config/db.js';
import { settings } from '../../config/settings.js';
import { AppError } from '../../utils/AppError.js';
import { transaction } from '../../utils/tx.js';
import { emitToUser } from '../../realtime/socket.js';
import { USER_FIELDS } from '../../middlewares/requireCustomer.js';
import { notify } from '../shared/notify.service.js';
import { closeWorkerOffers } from '../matching/dispatch.service.js';
import { LOCATION_MAX_AGE_MINUTES } from '../matching/candidate.js';
import { getBank, incomeBetween } from './finance.service.js';
import { BUSY_SQL, OPEN_JOB_STATUSES, availabilityOf } from './state.js';
import { DAY, vnDayStart } from './time.js';

export const REQUIRED_DOCS = ['id_card_front', 'id_card_back', 'portrait']; //3 loại ảnh bắt buộc: CCCD mặt trước, CCCD mặt sau, ảnh chân dung
export const DOC_TYPES = [...REQUIRED_DOCS, 'certificate']; //mọi loại giấy tờ = 3 loại bắt buộc + chứng chỉ (không bắt buộc)
//tên tiếng Việt của từng loại giấy tờ (để hiện trong câu thông báo)
export const DOC_LABEL = {
  id_card_front: 'CCCD mặt trước', //doc_type = 'id_card_front'
  id_card_back: 'CCCD mặt sau', //doc_type = 'id_card_back'
  portrait: 'Ảnh chân dung', //doc_type = 'portrait'
  certificate: 'Chứng chỉ', //doc_type = 'certificate'
};
const MAX_CERTIFICATES = 5; //tối đa 5 ảnh chứng chỉ
const DOC_FIELDS = 'id, doc_type, file_url, status, reject_reason, created_at, reviewed_at'; //các cột của bảng worker_documents gửi về app

//các cột của bảng workers gửi về app (kèm vài con số tính thêm: đang bận không, số đơn đã nhận / đã tự huỷ trong 30 ngày)
// "Bận" và tỷ lệ huỷ không lưu thành cột: tính từ orders / order_offers
const WORKER_FIELDS = `w.user_id, w.bio, w.experience_years, w.verification_status, w.verification_note, w.submitted_at,
  w.is_online, ${BUSY_SQL} AS is_busy, w.rating_avg, w.rating_count, w.total_jobs, w.location_updated_at,
  ST_Y(w.current_location::geometry) AS latitude, ST_X(w.current_location::geometry) AS longitude,
  (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
     AND f.status IN ('accepted', 'cancelled'))::int AS offers_taken,
  (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
     AND f.status = 'cancelled')::int AS offers_cancelled`;

// ── Dùng chung ──────────────────────────────────────────────────────────────

//ĐỌC DÒNG CỦA THỢ TRONG BẢNG workers. Dùng ở: hầu hết các hàm trong file này (me, updateProfile, setSkills, addDocument...)
// CSDL: ĐỌC workers (+ đếm order_offers 30 ngày). forUpdate = true thì khoá dòng tới khi lưu xong
export async function getWorker(db, userId, forUpdate = false) {
  const { rows } = await sql(db, `SELECT ${WORKER_FIELDS} FROM workers w WHERE w.user_id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [userId]); //đọc dòng workers của thợ (cột WORKER_FIELDS ở trên); forUpdate thì thêm FOR UPDATE để khoá dòng
  return rows[0]; //dòng của thợ (không có thì undefined)
}

//số sao trung bình; chưa có đánh giá nào thì null. Dùng ở: profileOut, home. Không đụng CSDL
const ratingOf = (w) => (w.rating_count > 0 ? Number(w.rating_avg) : null);

//vị trí của thợ (vĩ độ, kinh độ, lúc cập nhật); chưa có thì null. Dùng ở: profileOut, home. Không đụng CSDL
const locationOf = (w) =>
  w.latitude === null || w.latitude === undefined //chưa có vĩ độ (thợ chưa gửi vị trí lần nào)
    ? null //-> null
    : { latitude: w.latitude, longitude: w.longitude, updated_at: w.location_updated_at }; //có -> vĩ độ, kinh độ, lúc cập nhật

//vị trí còn mới không (cập nhật trong vòng LOCATION_MAX_AGE_MINUTES phút). Dùng ở: setAvailability (bật nhận đơn phải có vị trí mới), home. Không đụng CSDL
export const isLocationFresh = (w) =>
  !!w.location_updated_at && w.latitude !== null && Date.now() - new Date(w.location_updated_at).getTime() <= LOCATION_MAX_AGE_MINUTES * 60_000; //có vị trí và lần cập nhật cách bây giờ không quá LOCATION_MAX_AGE_MINUTES phút -> true

//ĐỌC CÁC NHÓM DỊCH VỤ THỢ ĐÃ CHỌN (kèm tên nhóm). Dùng ở: me, setSkills, submitVerification, setAvailability, home
// CSDL: ĐỌC worker_skills + service_categories (+ đếm services của mỗi nhóm)
// Chỉ lấy nhóm admin còn BẬT và còn ít nhất 1 dịch vụ đang bật (khớp các nhóm hiện ở màn Nhóm dịch vụ).
// Nhóm admin đã tắt thì coi như thợ không nhận nữa: không hiện, không gửi lên khi Lưu, lưu xong tự bị xoá khỏi worker_skills
async function skillsOf(db, workerId) {
  const { rows } = await sql(
    db,
    `SELECT ws.category_id, c.name AS category_name,
            (SELECT COUNT(*) FROM services s WHERE s.category_id = c.id AND s.is_active)::int AS service_count
     FROM worker_skills ws JOIN service_categories c ON c.id = ws.category_id
     WHERE ws.worker_id = $1 AND c.is_active
       AND EXISTS (SELECT 1 FROM services s WHERE s.category_id = c.id AND s.is_active)
     ORDER BY c.sort_order, c.name`,
    [workerId], //đọc các nhóm thợ đã chọn (worker_skills) còn bật + còn dịch vụ, kèm tên nhóm và số dịch vụ, xếp theo thứ tự admin đặt
  );
  return rows; //VD [{ category_id: 1, category_name: 'Điện', service_count: 4 }]
}

/** Giấy tờ của thợ, mới -> cũ */
//ĐỌC CÁC ẢNH GIẤY TỜ CỦA THỢ. Dùng ở: me, submitVerification
// CSDL: ĐỌC worker_documents
async function documentsOf(db, workerId) {
  const { rows } = await sql(db, `SELECT ${DOC_FIELDS} FROM worker_documents WHERE worker_id = $1 ORDER BY created_at DESC, id DESC`, [ //đọc mọi ảnh giấy tờ của thợ, mới nhất trước
    workerId,
  ]);
  return rows; //danh sách ảnh giấy tờ
}

//TÍNH HỒ SƠ ĐỦ HAY THIẾU (chính là `ob` ở màn Hoàn thiện hồ sơ). Dùng ở: me, submitVerification. Không đụng CSDL (chỉ tính từ dữ liệu đã đọc)
function onboardingOf(user, w, skillsCount, docs) {
  const latest = {}; //ảnh MỚI NHẤT của mỗi loại, VD latest.portrait = ảnh chân dung mới nhất
  const usable = new Set(); //các loại đã có ít nhất 1 ảnh dùng được (đang chờ duyệt hoặc đã duyệt)
  for (const d of docs) { //đi qua từng ảnh (đã sắp mới -> cũ):
    // docs đã sắp mới -> cũ
    latest[d.doc_type] ??= d; //loại này chưa có ảnh trong latest thì lấy ảnh này (ảnh đầu tiên gặp = mới nhất)
    if (d.status === 'pending' || d.status === 'approved') usable.add(d.doc_type); //ảnh đang chờ / đã duyệt -> loại này coi như đã có (ảnh bị từ chối không tính)
  }
  const missing = []; //danh sách "Còn thiếu"
  if (!user.phone) missing.push('Thêm số điện thoại liên hệ'); //chưa có SĐT
  if (!skillsCount) missing.push('Chọn ít nhất 1 nhóm dịch vụ nhận làm'); //chưa chọn nhóm dịch vụ
  for (const t of REQUIRED_DOCS) { //thiếu ảnh bắt buộc nào thì thêm dòng "Tải lên ..." (bị từ chối thì "Tải lại ...")
    if (usable.has(t)) continue; //loại này đã có ảnh dùng được -> bỏ qua
    const label = DOC_LABEL[t].startsWith('CCCD') ? DOC_LABEL[t] : DOC_LABEL[t][0].toLowerCase() + DOC_LABEL[t].slice(1); //tên loại: CCCD giữ nguyên, còn lại viết thường chữ đầu ("ảnh chân dung")
    missing.push(`${latest[t]?.status === 'rejected' ? 'Tải lại' : 'Tải lên'} ${label}`); //VD "Tải lên CCCD mặt sau"; ảnh mới nhất bị từ chối thì "Tải lại ..."
  }
  // Lý do chung của lần từ chối hồ sơ luôn hiện 1 lần ở đầu (kể cả khi giấy tờ không bị đánh dấu riêng).
  // Admin từ chối cả hồ sơ thì mọi giấy tờ cùng mang lý do đó -> không lặp lại theo từng ảnh,
  // chỉ liệt kê thêm ảnh nào có lý do riêng.
  const note = w.verification_status === 'rejected' ? w.verification_note?.trim() || null : null; //lý do chung admin ghi khi từ chối hồ sơ (workers.verification_note); không bị từ chối thì null
  const reasons = Object.values(latest) //danh sách lý do từ chối:
    .filter((d) => d.status === 'rejected' && d.reject_reason && d.reject_reason.trim() !== note) //ảnh mới nhất bị từ chối, có lý do riêng khác lý do chung
    .map((d) => `${DOC_LABEL[d.doc_type] ?? d.doc_type}: ${d.reject_reason}`); //VD "Ảnh chân dung: Ảnh mờ"
  if (note) reasons.unshift(`Hồ sơ bị từ chối: ${note}`); //có lý do chung thì đưa lên đầu danh sách

  return { //gói onboarding (màn Hoàn thiện hồ sơ đọc gói này):
    verification_status: w.verification_status, //trạng thái duyệt: pending / approved / rejected
    submitted_at: w.submitted_at, //lúc gửi hồ sơ (null = chưa gửi)
    has_phone: !!user.phone, //đã có SĐT chưa
    has_skills: skillsCount > 0, //đã chọn nhóm dịch vụ chưa
    documents: Object.fromEntries(DOC_TYPES.map((t) => [t, latest[t]?.status ?? null])), //trạng thái ảnh mới nhất của từng loại, VD { portrait: 'pending', certificate: null }
    reject_reasons: reasons, //các lý do từ chối (khung đỏ trên màn)
    missing, //các mục "Còn thiếu"
    //gửi được khi: không còn thiếu gì + chưa được duyệt + (chưa gửi lần nào hoặc đã bị từ chối)
    can_submit: !missing.length && w.verification_status !== 'approved' && (!w.submitted_at || w.verification_status === 'rejected'),
  };
}

/**
 * Trạng thái hồ sơ xác minh theo góc nhìn của thợ:
 *  approved · pending (đã gửi, chờ admin) · rejected (bị từ chối, sửa rồi gửi lại) · not_submitted (chưa gửi)
 */
//Dùng ở: profileOut (gửi về app thành review_state), blockersOf, deleteDocument, home. Không đụng CSDL
export const reviewStateOf = (w) =>
  w.verification_status === 'approved' //đã duyệt
    ? 'approved' //-> approved
    : w.verification_status === 'rejected' //không thì: bị từ chối
      ? 'rejected' //-> rejected
      : w.submitted_at //không thì: đã gửi hồ sơ chưa
        ? 'pending' //đã gửi -> pending (chờ duyệt)
        : 'not_submitted'; //chưa gửi -> not_submitted

/** Lý do thợ chưa thể bật nhận đơn (rỗng = được bật). Câu đầu tiên là câu app hiển thị khi bấm bật nhận đơn. */
//Dùng ở: setAvailability (bấm bật nhận đơn), home (thẻ nhắc ở Trang chủ). Không đụng CSDL
function blockersOf(user, w, skillsCount) {
  const out = []; //danh sách lý do chưa bật được
  const state = reviewStateOf(w); //trạng thái hồ sơ (hàm reviewStateOf ở trên)
  if (state === 'not_submitted') out.push('Bạn chưa gửi hồ sơ xác minh'); //chưa gửi hồ sơ
  if (state === 'pending') out.push('Hồ sơ đang chờ quản trị viên duyệt'); //đang chờ admin duyệt
  if (state === 'rejected') { //bị từ chối -> kèm lý do của admin nếu có
    out.push(`Hồ sơ chưa được duyệt${w.verification_note ? `: ${w.verification_note}` : ''}`);
  }
  if (!user.phone) out.push('Chưa có số điện thoại liên hệ'); //chưa có SĐT
  if (!skillsCount) out.push('Chưa chọn nhóm dịch vụ nhận làm'); //chưa chọn nhóm dịch vụ
  return out; //rỗng = được bật nhận đơn
}

//GOM THÔNG TIN THỢ thành phần `profile` gửi về app (me.data.profile). Dùng ở: me. Không đụng CSDL
const profileOut = (w) => ({
  bio: w.bio, //giới thiệu bản thân
  experience_years: w.experience_years, //số năm kinh nghiệm
  availability: availabilityOf(w), //'offline' / 'online' / 'busy' (availabilityOf trong state.js)
  verification_status: w.verification_status, //trạng thái duyệt lưu trong workers
  verification_note: w.verification_note, //lý do admin từ chối (nếu có)
  review_state: reviewStateOf(w), //trạng thái hồ sơ theo góc nhìn của thợ (có thêm not_submitted)
  submitted_at: w.submitted_at, //lúc gửi hồ sơ
  rating_avg: ratingOf(w), //số sao trung bình (chưa có đánh giá thì null)
  rating_count: w.rating_count, //số lượt đánh giá
  total_jobs: w.total_jobs, //tổng số đơn đã hoàn thành
  // Tỷ lệ thợ tự huỷ sau khi nhận đơn (30 ngày); chưa nhận đơn nào thì null
  cancel_rate: w.offers_taken ? Math.round((w.offers_cancelled / w.offers_taken) * 1000) / 1000 : null,
  location: locationOf(w), //vị trí gần nhất (null nếu chưa có)
});

// ── Hồ sơ ───────────────────────────────────────────────────────────────────

// ===== HÀM me: đọc HỒ SƠ ĐẦY ĐỦ của thợ, gom thành 1 gói gửi về app =====
// CHẠY KHI: app gọi GET /api/worker/me (useWorkerMe: mở màn Hoàn thiện hồ sơ, Thông tin cá nhân, Tài khoản...)
// DÙNG Ở: hàm me trong account.controller.js; cuối hàm updateProfile, submitVerification (lưu xong trả luôn hồ sơ mới)
// CSDL: chỉ ĐỌC. users (id, email, phone, full_name, avatar_url, role, status) · workers (dòng của thợ, gồm cả bank_*) · worker_skills + service_categories · worker_documents
export async function me(userId) {
  const { rows: u } = await q(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [userId]); //đọc dòng của thợ trong bảng users
  const user = u[0]; //dòng users của thợ
  const w = await getWorker(pool, userId); //đọc dòng của thợ trong bảng workers
  const [skills, docs, bank] = await Promise.all([skillsOf(pool, userId), documentsOf(pool, userId), getBank(pool, userId)]); //đọc cùng lúc: nhóm dịch vụ, ảnh giấy tờ, tài khoản ngân hàng
  return { //gói hồ sơ gửi về app (= me.data bên app)
    user, //-> me.data.user
    profile: profileOut(w), //-> me.data.profile (trạng thái duyệt, kinh nghiệm, số sao...)
    skills, //-> me.data.skills
    documents: docs, //-> me.data.documents
    bank_account: bank, //-> me.data.bank_account (null = chưa liên kết ngân hàng)
    onboarding: onboardingOf(user, w, skills.length, docs), //-> me.data.onboarding = ob ở màn Hoàn thiện hồ sơ
    settings: { //vài con số quy tắc để app hiện
      commission_rate: settings.commissionRate, //phí nền tảng 0.15 (15%)
      min_withdrawal: settings.minWithdrawal, //mức rút tối thiểu 50.000đ
    },
  };
}

// ===== HÀM updateProfile: LƯU THÔNG TIN CÁ NHÂN =====
// CHẠY KHI: bấm "Lưu thông tin" ở màn Thông tin cá nhân (app gọi PATCH /api/worker/profile)
// DÙNG Ở: hàm updateProfile trong account.controller.js
// CSDL:
//   - Trước khi lưu: ĐỌC bảng users, tìm xem số điện thoại mới có đang thuộc tài khoản khác không (có thì báo lỗi, không lưu gì)
//   - Lưu: SỬA bảng users (full_name, phone, avatar_url, updated_at) và SỬA bảng workers (bio, experience_years, updated_at)
export async function updateProfile(userId, f) {
  // BƯỚC 1. Trước khi lưu, kiểm tra số điện thoại có bị trùng không
  if (f.phone !== undefined) { 
    const { rows } = await q('SELECT 1 FROM users WHERE phone = $1 AND id <> $2', [f.phone, userId]); //tìm tài khoản KHÁC (id khác thợ này) đang dùng số này
    if (rows.length) throw new AppError(409, 'Số điện thoại đã được dùng cho tài khoản khác'); //có -> 409, không lưu gì
  }
  // BƯỚC 2. Lưu: sửa 2 bảng users và workers.
  // Đặt trong transaction để 2 bảng được sửa cùng lúc: lỗi giữa chừng thì không bảng nào bị sửa.
  await transaction(async (db) => { 
    // 2a. Sửa bảng users (thông tin chung của tài khoản), chỉ sửa dòng của thợ này (WHERE id = $1):
    //   full_name  = COALESCE($2, full_name): có gửi họ tên mới thì dùng tên mới, không gửi thì giữ tên cũ
    //   phone      = COALESCE($3, phone): có gửi số điện thoại mới thì dùng số mới, không gửi thì giữ số cũ
    //   avatar_url = CASE WHEN $4 THEN $5 ELSE avatar_url: có gửi ảnh thì đặt theo ảnh gửi (gửi trống = bỏ ảnh), không gửi thì giữ ảnh cũ
    //   updated_at = NOW(): ghi lại giờ sửa
    //   (COALESCE = lấy giá trị đầu tiên không trống. Ảnh dùng CASE vì "gửi trống" có thể là thợ cố ý bỏ ảnh, COALESCE sẽ bỏ qua giá trị trống đó)
    await sql( 
      db,
      `UPDATE users SET
         full_name = COALESCE($2, full_name),
         phone = COALESCE($3, phone),
         avatar_url = CASE WHEN $4::boolean THEN $5 ELSE avatar_url END,
         updated_at = NOW()
       WHERE id = $1`,
      [userId, f.full_name ?? null, f.phone ?? null, f.avatar_url !== undefined, f.avatar_url ?? null], //giá trị điền vào: $1 = id thợ, $2 = họ tên, $3 = số điện thoại, $4 = có gửi ảnh không (đúng/sai), $5 = ảnh
    );
    // 2b. Sửa bảng workers (thông tin riêng của thợ), chỉ sửa dòng của thợ này (WHERE user_id = $1):
    //   bio              = CASE WHEN $2 THEN $3 ELSE bio: có gửi giới thiệu thì đặt theo cái gửi (gửi trống = xoá giới thiệu), không gửi thì giữ cũ
    //   experience_years = COALESCE($4, experience_years): có gửi số năm kinh nghiệm thì dùng số mới, không gửi thì giữ số cũ
    //   updated_at       = NOW(): ghi lại giờ sửa
    await sql( 
      db,
      `UPDATE workers SET
         bio = CASE WHEN $2::boolean THEN $3 ELSE bio END,
         experience_years = COALESCE($4, experience_years),
         updated_at = NOW()
       WHERE user_id = $1`,
      [userId, f.bio !== undefined, f.bio ?? null, f.experience_years ?? null], //giá trị điền vào: $1 = id thợ, $2 = có gửi giới thiệu không (đúng/sai), $3 = giới thiệu, $4 = số năm kinh nghiệm
    );
  });
  // BƯỚC 3. Sau khi lưu: đọc lại hồ sơ mới (gọi hàm me ở trên) rồi trả về controller -> controller gửi về app, app cập nhật màn
  return me(userId); 
}

/** Chọn nhóm dịch vụ nhận làm: hệ thống chỉ mời thợ những đơn thuộc các nhóm này */
// ===== HÀM setSkills: LƯU CÁC NHÓM DỊCH VỤ THỢ NHẬN LÀM =====
// CHẠY KHI: bấm "Lưu" ở màn Nhóm dịch vụ (app gọi PUT /api/worker/skills)
// DÙNG Ở: hàm setSkills trong account.controller.js
// CSDL:
//   - Trước khi lưu: ĐỌC bảng service_categories, kiểm tra các nhóm gửi lên có tồn tại và đang hoạt động không (có nhóm sai thì báo lỗi, không lưu gì)
//   - Lưu: XOÁ toàn bộ dòng cũ của thợ trong bảng worker_skills, rồi THÊM mỗi nhóm vừa chọn một dòng (worker_id, category_id)
//   - Sau khi lưu: ĐỌC lại bảng worker_skills (kèm tên nhóm ở service_categories) để trả danh sách nhóm đã lưu về app
export async function setSkills(userId, categoryIds) {
  const ids = [...new Set(categoryIds)]; //bỏ nhóm bị trùng
  const { rows } = await q('SELECT id FROM service_categories WHERE id = ANY($1::int[]) AND is_active', [ids]); //1. kiểm tra các nhóm có tồn tại và đang hoạt động
  //gửi lên 2 nhóm mà CSDL chỉ tìm thấy 1 nhóm hợp lệ -> có nhóm sai -> báo lỗi, dừng
  if (rows.length !== ids.length) throw new AppError(400, 'Có nhóm dịch vụ không tồn tại hoặc đã ngừng');
  //transaction: xoá và thêm đi cùng nhau, thêm bị lỗi thì việc xoá cũng được huỷ (thợ không bị mất hết nhóm)
  await transaction(async (db) => {
    await sql(db, 'DELETE FROM worker_skills WHERE worker_id = $1', [userId]); //2. xoá hết nhóm cũ
    await sql(db, 'INSERT INTO worker_skills (worker_id, category_id) SELECT $1, unnest($2::int[])', [userId, ids]); //3. thêm lại các nhóm vừa chọn
  });
  return skillsOf(pool, userId); //đọc lại danh sách nhóm đã lưu, trả về controller
}

/** Dịch vụ cụ thể của từng nhóm (màn Nhóm dịch vụ của app thợ) */
// ===== HÀM catalogServices: DANH SÁCH DỊCH VỤ CỤ THỂ CỦA TỪNG NHÓM (để thợ xem nhóm đó gồm những việc gì) =====
// CHẠY KHI: mở màn Nhóm dịch vụ (app gọi GET /api/worker/catalog/services)
// DÙNG Ở: hàm services trong account.controller.js
// CSDL: chỉ ĐỌC services + service_categories
export async function catalogServices() {
  const { rows } = await q( //câu SQL dưới: đọc mọi dịch vụ đang bật thuộc nhóm đang bật, kèm tên nhóm, xếp theo nhóm rồi giá
    `SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description, s.base_price, s.unit
     FROM services s JOIN service_categories c ON c.id = s.category_id
     WHERE s.is_active AND c.is_active ORDER BY c.sort_order, c.name, s.base_price, s.name`,
  );
  return rows; //danh sách dịch vụ, VD { name: 'Sửa ổ cắm', category_name: 'Điện', base_price: 150000 }
}

// ── Giấy tờ xác minh ────────────────────────────────────────────────────────

/**
 * Tải ảnh 1 giấy tờ.
 *  - Ảnh bắt buộc, hồ sơ chưa duyệt: mỗi loại 1 ảnh -> có rồi thì thay ảnh đó (chờ duyệt lại).
 *  - Ảnh bắt buộc, hồ sơ đã duyệt: thêm 1 ảnh mới chờ duyệt bên cạnh ảnh đang dùng (đã có ảnh mới thì thay ảnh mới).
 *  - Chứng chỉ: thêm 1 ảnh (tối đa 5, không tính ảnh bị từ chối).
 */
// ===== HÀM addDocument: LƯU 1 ẢNH GIẤY TỜ (ảnh đã được tải lên máy chủ trước đó) =====
// CHẠY KHI: chụp/chọn ảnh xong ở màn Giấy tờ xác minh (app gọi POST /api/worker/documents)
// DÙNG Ở: hàm addDocument trong account.controller.js
// CSDL:
//   - Trước khi lưu: ĐỌC workers (hồ sơ đã duyệt chưa); chứng chỉ thì ĐỌC worker_documents đếm, đủ 5 thì báo lỗi
//   - Lưu: ảnh bắt buộc đã có thì SỬA dòng cũ trong worker_documents, chưa có (hoặc chứng chỉ) thì THÊM dòng mới
//   - Sau khi lưu (hồ sơ đã duyệt): THÊM notifications báo admin
export async function addDocument(userId, docType, fileUrl) {
  return transaction(async (db, after) => {
    const w = await getWorker(db, userId, true); //ĐỌC dòng thợ trong bảng workers (khoá tới khi lưu xong) //ĐỌC dòng thợ trong workers, khoá tới khi xoá xong
    const approved = w.verification_status === 'approved'; //hồ sơ đã được duyệt chưa
    let doc = null; //dòng ảnh sẽ trả về (chưa có)
    if (docType === 'certificate') { //CHỨNG CHỈ: chỉ kiểm tra chưa quá 5 ảnh, rồi thêm mới ở dưới
      //ĐẾM số chứng chỉ của thợ trong worker_documents (không tính ảnh bị từ chối) -> rows[0].n
      const { rows } = await sql(
        db,
        "SELECT COUNT(*)::int AS n FROM worker_documents WHERE worker_id = $1 AND doc_type = 'certificate' AND status <> 'rejected'",
        [userId],
      );
      if (rows[0].n >= MAX_CERTIFICATES) throw new AppError(400, `Tối đa ${MAX_CERTIFICATES} ảnh chứng chỉ`); //đủ 5 rồi -> báo lỗi, không lưu
    } else { //ẢNH BẮT BUỘC: đã có ảnh loại này thì THAY (sửa dòng cũ), chờ duyệt lại
      // Ảnh sẽ bị thay: chưa duyệt -> ảnh hiện có của loại đó; đã duyệt -> ảnh mới chưa được duyệt (nếu có)
      //SỬA ảnh mới nhất cùng loại trong worker_documents: file_url = ảnh mới, status = 'pending', xoá lý do từ chối + người/giờ duyệt
      const { rows } = await sql(
        db,
        `UPDATE worker_documents SET file_url = $3, status = 'pending', reject_reason = NULL, reviewed_by = NULL,
                reviewed_at = NULL, created_at = NOW()
         WHERE id = (SELECT id FROM worker_documents WHERE worker_id = $1 AND doc_type = $2 ${approved ? "AND status <> 'approved'" : ''}
                     ORDER BY created_at DESC LIMIT 1)
         RETURNING ${DOC_FIELDS}`,
        [userId, docType, fileUrl],
      );
      doc = rows[0] ?? null; //không có dòng nào để sửa -> null -> xuống dưới THÊM mới
    }
    if (!doc) { //chưa có ảnh nào để thay (hoặc là chứng chỉ) -> THÊM dòng mới
      //THÊM 1 dòng vào worker_documents (worker_id, doc_type, file_url); status tự là 'pending'
      const { rows } = await sql(
        db,
        `INSERT INTO worker_documents (worker_id, doc_type, file_url) VALUES ($1, $2, $3) RETURNING ${DOC_FIELDS}`,
        [userId, docType, fileUrl],
      );
      doc = rows[0]; //dòng vừa thêm
    }
    if (approved) { //hồ sơ đã duyệt mà gửi ảnh mới -> báo admin duyệt ảnh mới
      // Thợ đang hoạt động gửi ảnh mới: báo admin duyệt (thợ vẫn nhận đơn bình thường)
      const { rows: u } = await sql(db, 'SELECT full_name FROM users WHERE id = $1', [userId]); //ĐỌC họ tên thợ trong users để ghi vào thông báo
      after(() => notifyAdmins('Thợ cập nhật giấy tờ', `${u[0].full_name} vừa gửi ảnh mới: ${DOC_LABEL[docType]}`, userId)); //lưu xong mới báo mọi admin (hàm notifyAdmins ở dưới)
    }
    return { document: doc, message: `Đã tải lên ${DOC_LABEL[docType]}` }; //trả ảnh vừa lưu + câu báo, VD "Đã tải lên CCCD mặt trước"
  });
}

// ===== HÀM deleteDocument: XOÁ 1 ẢNH GIẤY TỜ =====
// CHẠY KHI: bấm xoá ảnh ở màn Giấy tờ xác minh (app gọi DELETE /api/worker/documents/:id)
// DÙNG Ở: hàm deleteDocument trong account.controller.js
// CSDL: ĐỌC workers, worker_documents · XOÁ 1 dòng worker_documents · (đang chờ duyệt mà xoá ảnh bắt buộc) SỬA workers.submitted_at = NULL (phải gửi lại hồ sơ)
export async function deleteDocument(userId, docId) {
  await transaction(async (db) => {
    const w = await getWorker(db, userId, true);
    const { rows } = await sql(db, 'SELECT doc_type, status FROM worker_documents WHERE id = $1 AND worker_id = $2', [docId, userId]); //ĐỌC ảnh cần xoá, phải đúng của thợ này
    const doc = rows[0]; //ảnh đó (không có thì undefined)
    if (!doc) throw new AppError(404, 'Không tìm thấy giấy tờ'); //ảnh không phải của thợ này -> báo lỗi
    const required = REQUIRED_DOCS.includes(doc.doc_type); //có phải ảnh bắt buộc (2 mặt CCCD, chân dung) không
    if (w.verification_status === 'approved' && required && doc.status === 'approved') { //đã duyệt: ảnh bắt buộc đang dùng thì chỉ được thay, không được xoá
      throw new AppError(400, `${DOC_LABEL[doc.doc_type]} đang dùng cho hồ sơ đã duyệt nên chỉ thay được, không xoá được`); //VD "CCCD mặt trước đang dùng cho hồ sơ đã duyệt nên chỉ thay được, không xoá được"
    }
    await sql(db, 'DELETE FROM worker_documents WHERE id = $1', [docId]); //xoá ảnh
    // Hồ sơ đang chờ duyệt mà bỏ 1 ảnh bắt buộc: hồ sơ không còn đủ -> phải gửi lại
    if (required && reviewStateOf(w) === 'pending') { //xoá ảnh bắt buộc lúc hồ sơ đang chờ duyệt:
      await sql(db, 'UPDATE workers SET submitted_at = NULL, updated_at = NOW() WHERE user_id = $1', [userId]); //SỬA workers.submitted_at = NULL -> hồ sơ thành "chưa gửi", thợ phải bổ sung rồi gửi lại
    }
  });
}

//GỬI THÔNG BÁO CHO MỌI ADMIN. Dùng ở: addDocument, submitVerification
// CSDL: ĐỌC users (các tài khoản admin) · THÊM notifications (mỗi admin 1 dòng)
async function notifyAdmins(title, body, workerId) {
  const { rows } = await q("SELECT id FROM users WHERE role = 'admin' AND status = 'active'"); //ĐỌC id các tài khoản admin đang hoạt động
  for (const a of rows) await notify(a.id, { title, body, type: 'worker_verification', data: { worker_id: workerId } }); //mỗi admin: THÊM 1 dòng notifications + gửi 'notification:new' (web admin hiện thông báo)
}

// ===== HÀM submitVerification: NỘP HỒ SƠ CHO ADMIN DUYỆT =====
// CHẠY KHI: bấm "Gửi hồ sơ xét duyệt" ở màn Hoàn thiện hồ sơ hoặc màn Giấy tờ xác minh (app gọi POST /api/worker/verification/submit)
// DÙNG Ở: hàm submitVerification trong account.controller.js
// CSDL:
//   - Trước khi lưu: ĐỌC workers, users, worker_skills, worker_documents (để xem hồ sơ đủ chưa)
//   - Lưu: SỬA workers: submitted_at = bây giờ, verification_status = 'pending' (chờ duyệt)
//   - Sau khi lưu: THÊM notifications cho mọi admin
export async function submitVerification(userId) {
  await transaction(async (db, after) => {
    const w = await getWorker(db, userId, true); //đọc dòng thợ trong workers để biết đã duyệt chưa, đã gửi chưa; true = khoá dòng tới khi lưu xong (bấm "Gửi" 2 lần liền không bị gửi 2 lần)
    const { rows: u } = await sql(db, `SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [userId]); //đọc dòng thợ trong users để kiểm tra có SĐT chưa + lấy họ tên ghi vào thông báo cho admin
    const skills = await skillsOf(db, userId); //đọc nhóm dịch vụ thợ đã chọn, để kiểm tra đã chọn ít nhất 1 nhóm chưa
    const status = onboardingOf(u[0], w, skills.length, await documentsOf(db, userId)); //1. đọc ảnh giấy tờ rồi tính lại hồ sơ đủ hay thiếu: có SĐT, có nhóm, đủ 3 ảnh (không tin app)
    if (w.verification_status === 'approved') throw new AppError(400, 'Hồ sơ đã được duyệt'); //2a. đã duyệt rồi -> báo lỗi, không sửa gì trong csdl (Demo không gặp vì đã duyệt rồi thì không cho Gửi hồ sơ lại nữa)
    if (status.missing.length) throw new AppError(400, `Hồ sơ còn thiếu: ${status.missing.join('; ')}`); //2b. còn thiếu -> báo lỗi, kèm danh sách thiếu gì (Demo không gặp vì nếu nộp thiếu ảnh thì nút "Gửi hồ sơ" sẽ bị mờ và không ấn được)
    if (!status.can_submit) throw new AppError(400, 'Hồ sơ đã được gửi, vui lòng chờ duyệt'); //2c. hồ sơ ĐÃ GỬI RỒI, đang chờ duyệt, thợ không thay đổi gì mà bấm nộp lại -> báo lỗi "Hồ sơ đã được gửi, vui lòng chờ duyệt", không sửa CSDL, không báo admin lần nữa (Demo ít gặp)
    await sql( //3. GHI NHẬN ĐÃ NỘP HỒ SƠ: SỬA bảng workers, đúng dòng của thợ này
      db,
      "UPDATE workers SET submitted_at = NOW(), verification_status = 'pending', updated_at = NOW() WHERE user_id = $1", //submitted_at = giờ bấm nộp (có giá trị = "đã gửi") · verification_status = 'pending' (chờ admin duyệt; nếu trước đó bị từ chối thì đổi từ 'rejected' về 'pending') · updated_at = giờ sửa
      [userId], //$1 = id thợ đang bấm nộp -> chỉ sửa dòng của thợ này
    );
    after(() => notifyAdmins('Hồ sơ thợ chờ duyệt', `${u[0].full_name} vừa gửi hồ sơ xác minh`, userId)); //4. BÁO ADMIN: THÊM vào bảng notifications cho mỗi admin 1 dòng "Hồ sơ thợ chờ duyệt – Nguyễn Văn A vừa gửi hồ sơ xác minh", chuông trên web admin hiện ngay; after = chỉ chạy khi bước 3 đã lưu thành công (lỗi thì không báo)
  });
  return me(userId); //5. ĐỌC LẠI HỒ SƠ MỚI (gọi hàm me ở trên) rồi trả về controller -> app nhận hồ sơ có review_state = 'pending' -> màn Hoàn thiện hồ sơ đổi sang "Đang xét duyệt"
}
// ── Tài khoản ngân hàng ─────────────────────────────────────────────────────

// ===== HÀM setBank: LƯU TÀI KHOẢN NGÂN HÀNG NHẬN TIỀN RÚT =====
// CHẠY KHI: bấm Lưu ở màn tài khoản ngân hàng trong Ví (app gọi PUT /api/worker/bank-account)
// DÙNG Ở: hàm setBankAccount trong account.controller.js
// CSDL: SỬA workers: bank_name, bank_account_number, bank_account_holder, bank_updated_at
export async function setBank(userId, { bank_name, account_number, account_holder }) {
  await q(
    `UPDATE workers SET bank_name = $2, bank_account_number = $3, bank_account_holder = $4,
            bank_updated_at = NOW(), updated_at = NOW()
     WHERE user_id = $1`,
    [userId, bank_name, account_number, account_holder], //SỬA 4 cột ngân hàng của dòng thợ trong workers + giờ cập nhật
  );
  return getBank(pool, userId); //đọc lại tài khoản vừa lưu (getBank trong finance.service.js) -> trả về app
}

// ── Bật/tắt nhận đơn, vị trí ────────────────────────────────────────────────

/** Lưu vị trí mới nhất; trả về đơn thợ đang làm (nếu có) để đẩy vị trí cho khách của đơn đó theo dõi */
//Dùng ở: updateLocation, setAvailability
// CSDL: SỬA workers: current_location, location_updated_at · ĐỌC orders (đơn thợ đang làm, nếu có)
async function applyLocation(db, userId, lat, lng) {
  // ===== 1. LƯU VỊ TRÍ (HỌC KỸ) =====
  // Bảng workers, dòng của thợ này (WHERE user_id = $1):
  //   current_location    = toạ độ mới (lat, lng) đổi sang kiểu geography của PostGIS, để bộ ghép tính khoảng cách và lọc 10 km
  //   location_updated_at = NOW(): giờ nhận vị trí, để kiểm tra "vị trí mới trong 10 phút"
  // Chỉ GHI ĐÈ vị trí cũ, không lưu lịch sử đường đi
  // ST_MakePoint($3, $2): tạo điểm từ kinh độ (lng) trước, vĩ độ (lat) sau (thứ tự của PostGIS) · ST_SetSRID(..., 4326): hệ toạ độ GPS (đọc qua)
  await sql(
    db,
    `UPDATE workers SET current_location = ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography,
            location_updated_at = NOW(), updated_at = NOW()
     WHERE user_id = $1`,
    [userId, lat, lng],
  );
  // ===== 2. TÌM ĐƠN THỢ ĐANG LÀM (đọc qua) =====
  // Bảng orders: tìm đơn của thợ này (orders.worker_id) đang ở accepted / on_the_way / arrived / in_progress
  // Có đơn -> trả về id đơn + id khách, để updateLocation gửi vị trí cho khách đó qua Socket.IO (khách thấy thợ đang tới)
  // Không có đơn -> trả về null, không gửi cho ai
  const { rows } = await sql(db, 'SELECT id, customer_id FROM orders WHERE worker_id = $1 AND status = ANY($2::order_status[]) LIMIT 1', [
    userId,
    OPEN_JOB_STATUSES,
  ]);
  return rows[0] ?? null; //có đơn đang làm -> { id, customer_id } · không có -> null
}

// ===== HÀM updateLocation: LƯU VỊ TRÍ MỚI CỦA THỢ =====
// CHẠY KHI: app tự gửi vị trí định kỳ khi đang nhận đơn / đang làm đơn (hooks/useLocation.ts), hoặc thợ bấm cập nhật ở màn Vị trí (PATCH /api/worker/location)
// DÙNG Ở: hàm updateLocation trong account.controller.js
// CSDL: SỬA workers: current_location, location_updated_at (qua applyLocation)
export async function updateLocation(userId, lat, lng) {
  const job = await applyLocation(pool, userId, lat, lng); //lưu vị trí (hàm applyLocation ở trên), lấy đơn đang làm nếu có
  const updatedAt = new Date(); //giờ cập nhật gửi kèm
  //đang làm đơn thì gửi ngay vị trí cho khách của đơn đó (khách thấy thợ đang tới)
  if (job) emitToUser(job.customer_id, 'worker:location', { order_id: Number(job.id), lat, lng, updated_at: updatedAt });
  return { latitude: lat, longitude: lng, location_updated_at: updatedAt }; //trả vị trí vừa lưu về app
}

// ===== HÀM setAvailability: BẬT / TẮT NHẬN ĐƠN =====
// CHẠY KHI: thợ gạt công tắc Nhận đơn ở Trang chủ (hàm toggle trong HomeScreen.tsx); khi đăng xuất thì app tự gọi để tắt. App gọi PATCH /api/worker/availability
// DÙNG Ở: hàm setAvailability trong account.controller.js
// CSDL:
//   - Trước khi lưu: (BẬT, có toạ độ) SỬA workers: current_location, location_updated_at · ĐỌC users.phone, workers, worker_skills để kiểm tra đủ điều kiện
//   - Lưu: BẬT -> SỬA workers.is_online = TRUE · TẮT -> SỬA workers.is_online = FALSE + SỬA order_offers: lời mời đang chờ thợ này -> 'closed'
//   - Sau khi lưu: (TẮT) báo app thợ đóng popup lời mời · (đang làm đơn) gửi vị trí mới cho khách của đơn đó
export async function setAvailability(userId, online, coords) {
  return transaction(async (db, after) => { //transaction = các bước dưới lưu cùng nhau: 1 bước báo lỗi thì huỷ hết, CSDL như chưa bấm · after(...) = việc chỉ làm khi đã lưu thành công
    await getWorker(db, userId, true); //1. khoá dòng thợ trong workers tới khi lưu xong (true = khoá) -> 2 yêu cầu bật/tắt tới cùng lúc thì cái sau phải chờ cái trước xong, không bị lẫn (Demo không gặp: app đã chặn bấm 2 lần)
    let job = null; //đơn thợ đang làm, nếu có (dùng ở bước 4 để gửi vị trí cho khách)
    if (coords) job = await applyLocation(db, userId, coords.latitude, coords.longitude); //2. (Hiểu đơn giản: Nếu app có gửi toạ độ lên (tức lúc bật nhận đơn) thì lưu toạ độ đó vào bảng workers) app có gửi toạ độ (lúc BẬT) -> gọi applyLocation ở trên: SỬA workers.current_location = toạ độ vừa lấy, location_updated_at = bây giờ · trả về đơn đang làm (nếu có). TẮT thì app không gửi toạ độ -> bỏ qua
    if (online) { //Nếu bật nhận đơn (chỉ quan tâm await sql... ở dưới cùng)
      const { rows: u } = await sql(db, 'SELECT phone FROM users WHERE id = $1', [userId]); //đọc SĐT của thợ trong users (dùng ở dòng blockersOf: chưa có SĐT thì không cho bật)
      const w = await getWorker(db, userId); //đọc LẠI dòng thợ, lúc này đã có vị trí mới từ bước 2 (dùng ở dòng blockersOf và isLocationFresh bên dưới)
      const skills = await skillsOf(db, userId); //đọc các nhóm dịch vụ thợ đang làm, nhóm bị admin tắt thì không tính (dùng ở dòng blockersOf: 0 nhóm thì không cho bật)
      const problems = blockersOf(u[0], w, skills.length); //danh sách lý do chưa bật được: chưa duyệt / thiếu SĐT / không có nhóm dịch vụ (rỗng = được bật) (dùng ở dòng if ngay dưới)
      if (problems.length) throw new AppError(400, problems[0]); //3a. còn lý do -> báo lỗi câu đầu tiên, CSDL không đổi (Demo không gặp: app đã chặn trước bằng hộp giải thích; chỉ gặp khi admin vừa từ chối hồ sơ mà Trang chủ chưa kịp tải lại)
      //chưa có vị trí mới -> báo lỗi
      if (!isLocationFresh(w)) throw new AppError(400, 'Cần bật định vị để nhận đơn quanh bạn'); //3b. chưa có vị trí hoặc vị trí cũ quá 10 phút -> báo lỗi, CSDL không đổi (Demo không gặp: app luôn lấy GPS rồi gửi kèm khi bật)
      //CHỈ QUAN TÂM DÒNG CUỐI
      await sql(db, 'UPDATE workers SET is_online = TRUE, updated_at = NOW() WHERE user_id = $1', [userId]); //BẬT NHẬN ĐƠN: SỬA bảng workers · dòng của thợ đang bấm ($1 = userId) · is_online = TRUE, updated_at = bây giờ -> từ nhịp ghép kế tiếp (2 giây) bộ ghép bắt đầu xét thợ này
    } else { //Nếu tắt công tắc nhận đơn
      await sql(db, 'UPDATE workers SET is_online = FALSE, updated_at = NOW() WHERE user_id = $1', [userId]); //TẮT NHẬN ĐƠN: SỬA bảng workers · dòng của thợ đang bấm ($1 = userId) · is_online = FALSE, updated_at = bây giờ -> bộ ghép bỏ qua thợ này, không gửi lời mời mới
      await closeWorkerOffers(db, after, userId); //(hiểu đơn giản dòng này xử lý trường hợp nếu thợ đó đã được ghép đơn và đang đếm ngược nhưng thợ chủ động tắt công tắc nhận đơn thì nhịp ghép kế tiếp (2 giây sau), bộ ghép thấy đơn này không còn lời mời nào đang chờ, nên mời ngay thợ khác) gọi closeWorkerOffers trong matching/dispatch.service.js: SỬA bảng order_offers · lời mời thợ này đang chờ trả lời (status = 'offered') -> status = 'closed' · đơn chuyển ngay cho thợ khác, khách không phải chờ hết 60 giây
    }
    //Mấy dòng dưới chỉ phòng hờ, demo không gặp
    if (job && coords) { //4. đang làm đơn + có vị trí mới -> sau khi lưu xong, gửi vị trí cho khách của đơn đó qua Socket (khách thấy thợ trên bản đồ). Demo ít gặp: chỉ khi đang có việc mà bật công tắc "Nhận đơn mới khi xong việc này"
      after(() =>
        emitToUser(job.customer_id, 'worker:location', { order_id: Number(job.id), lat: coords.latitude, lng: coords.longitude, updated_at: new Date() }),
      );
    }
    const w = await getWorker(db, userId); //5. đọc lại dòng thợ sau khi sửa (dùng ở return ngay dưới)
    return { //trả về app (app thợ hiện không dùng kết quả này mà tải lại Trang chủ)
      availability: availabilityOf(w), //'online' (bật, rảnh) / 'busy' (bật, đang có việc) / 'offline' (tắt)
      location_fresh: isLocationFresh(w), //vị trí còn mới (dưới 10 phút) không
      message: online ? 'Đã bật nhận đơn' : 'Đã tắt nhận đơn', //câu báo theo bật / tắt
    };
  });
}

/**
 * Admin bỏ duyệt / từ chối hồ sơ: tắt nhận đơn và thu hồi lời mời đang chờ, để app không còn
 * hiện "Đang nhận đơn" với một thợ đã bị chặn (bộ ghép vốn đã bỏ qua thợ chưa duyệt).
 * Việc đang làm dở (nếu có) vẫn giữ để thợ làm nốt với khách.
 */
// DÙNG Ở: worker.controller.js của web quản trị, khi admin từ chối hồ sơ thợ
// CSDL: SỬA workers.is_online = FALSE · SỬA order_offers: lời mời đang chờ -> 'closed'
export async function onVerificationRevoked(userId) {
  return transaction(async (db, after) => {
    await sql(db, 'UPDATE workers SET is_online = FALSE, updated_at = NOW() WHERE user_id = $1', [userId]); //tắt nhận đơn của thợ bị bỏ duyệt
    await closeWorkerOffers(db, after, userId); //đóng lời mời đang chờ thợ này (dispatch.service.js)
  });
}

// ── Trang chủ ───────────────────────────────────────────────────────────────

// ===== HÀM home: GOM DỮ LIỆU CHO TRANG CHỦ =====
// CHẠY KHI: mở Trang chủ (app gọi GET /api/worker/home, tự hỏi lại định kỳ)
// DÙNG Ở: hàm home trong account.controller.js
// CSDL: chỉ ĐỌC. users · workers · worker_skills · orders (thu nhập hôm nay / 7 ngày, đơn đang làm) · notifications (đếm chưa đọc)
export async function home(userId, { jobItems }) {
  const { rows: u } = await q(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [userId]); //ĐỌC dòng users của thợ (cần SĐT để biết còn thiếu gì)
  const w = await getWorker(pool, userId); //ĐỌC dòng workers của thợ
  const today = vnDayStart(); //0h hôm nay giờ Việt Nam
  const [skills, todayStats, weekStats, unread, open] = await Promise.all([ //đọc cùng lúc 5 thứ:
    skillsOf(pool, userId), //1. nhóm dịch vụ đã chọn
    incomeBetween(userId, today, today + DAY), //2. thu nhập hôm nay (finance.service.js)
    incomeBetween(userId, today - 6 * DAY, today + DAY), //3. thu nhập 7 ngày gần nhất (6 ngày trước + hôm nay)
    q('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT is_read', [userId]), //4. số thông báo chưa đọc
    // Mỗi thợ giữ tối đa 1 đơn chưa xong
    q('SELECT id FROM orders WHERE worker_id = $1 AND status = ANY($2::order_status[]) ORDER BY accepted_at DESC LIMIT 1', [ //5. id đơn đang làm (accepted / on_the_way / arrived / in_progress)
      userId,
      OPEN_JOB_STATUSES,
    ]),
  ]);
  const [active] = open.rows.length ? await jobItems(userId, [open.rows[0].id]) : []; //có đơn đang làm -> lấy thẻ đơn đó (jobItems trong job.service.js) -> thẻ "Việc đang làm" ở Trang chủ
  const problems = blockersOf(u[0], w, skills.length); //lý do chưa bật nhận đơn được (để Trang chủ hiện thẻ nhắc)
  const rating = ratingOf(w); //số sao trung bình
  return { //gói dữ liệu Trang chủ
    availability: availabilityOf(w), //công tắc: offline / online / busy
    verification_status: w.verification_status, //trạng thái duyệt
    verification_note: w.verification_note, //lý do từ chối (nếu có)
    review_state: reviewStateOf(w), //trạng thái hồ sơ theo góc nhìn thợ
    can_go_online: !problems.length, //được bật nhận đơn không (không còn lý do nào)
    blockers: problems, //các lý do chưa bật được (HomeScreen.tsx dùng trong explainBlocked)
    location_fresh: isLocationFresh(w), //vị trí còn mới không
    today: todayStats, //ô thu nhập hôm nay: { completed, gross_income, net_income }
    week: weekStats, //thu nhập 7 ngày
    rating_avg: rating, //số sao trung bình (null = chưa có đánh giá)
    rating_count: w.rating_count, //số lượt đánh giá
    active_job: active ?? null, //thẻ việc đang làm (null = không có)
    unread_notifications: unread.rows[0].n, //số chấm đỏ trên chuông
    location: locationOf(w), //vị trí gần nhất
  };
}
