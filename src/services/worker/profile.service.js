/**
 * App thợ: hồ sơ, nhóm dịch vụ, giấy tờ xác minh, tài khoản ngân hàng, bật/tắt nhận đơn, vị trí, trang chủ.  [B]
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
import { acceptanceRate } from '../../algorithms/scoring.js';
import { getBank, incomeBetween } from './finance.service.js';
import { BUSY_SQL, OPEN_JOB_STATUSES, availabilityOf } from './state.js';
import { DAY, vnDayStart } from './time.js';

export const REQUIRED_DOCS = ['id_card_front', 'id_card_back', 'portrait'];
export const DOC_TYPES = [...REQUIRED_DOCS, 'certificate'];
export const DOC_LABEL = {
  id_card_front: 'CCCD mặt trước',
  id_card_back: 'CCCD mặt sau',
  portrait: 'Ảnh chân dung',
  certificate: 'Chứng chỉ / giấy tờ khác',
};
const MAX_CERTIFICATES = 5;
const DOC_FIELDS = 'id, doc_type, file_url, status, reject_reason, created_at, reviewed_at';

// "Bận", tỷ lệ nhận đơn, tỷ lệ huỷ không lưu thành cột: tính từ orders / order_offers (lời mời 30 ngày gần nhất)
const WORKER_FIELDS = `w.user_id, w.bio, w.experience_years, w.verification_status, w.verification_note, w.submitted_at,
  w.is_online, ${BUSY_SQL} AS is_busy, w.rating_avg, w.rating_count, w.total_jobs, w.wallet_balance, w.location_updated_at,
  ST_Y(w.current_location::geometry) AS latitude, ST_X(w.current_location::geometry) AS longitude,
  (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
     AND f.status IN ('accepted', 'cancelled'))::int AS offers_taken,
  (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
     AND f.status IN ('rejected', 'expired'))::int AS offers_missed,
  (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
     AND f.status = 'cancelled')::int AS offers_cancelled`;

// ── Dùng chung ──────────────────────────────────────────────────────────────

export async function getWorker(db, userId, forUpdate = false) {
  const load = () => sql(db, `SELECT ${WORKER_FIELDS} FROM workers w WHERE w.user_id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [userId]);
  let { rows } = await load();
  if (!rows[0]) {
    // Tài khoản thợ tạo trước khi có hồ sơ: tạo bù
    await sql(db, 'INSERT INTO workers (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
    ({ rows } = await load());
  }
  return rows[0];
}

const ratingOf = (w) => (w.rating_count > 0 ? Number(w.rating_avg) : null);

const locationOf = (w) =>
  w.latitude === null || w.latitude === undefined
    ? null
    : { latitude: w.latitude, longitude: w.longitude, updated_at: w.location_updated_at };

export const isLocationFresh = (w) =>
  !!w.location_updated_at && w.latitude !== null && Date.now() - new Date(w.location_updated_at).getTime() <= LOCATION_MAX_AGE_MINUTES * 60_000;

async function skillsOf(db, workerId) {
  const { rows } = await sql(
    db,
    `SELECT ws.category_id, c.name AS category_name,
            (SELECT COUNT(*) FROM services s WHERE s.category_id = c.id AND s.is_active)::int AS service_count
     FROM worker_skills ws JOIN service_categories c ON c.id = ws.category_id
     WHERE ws.worker_id = $1 ORDER BY c.sort_order, c.name`,
    [workerId],
  );
  return rows;
}

/** Giấy tờ của thợ, mới -> cũ */
async function documentsOf(db, workerId) {
  const { rows } = await sql(db, `SELECT ${DOC_FIELDS} FROM worker_documents WHERE worker_id = $1 ORDER BY created_at DESC, id DESC`, [
    workerId,
  ]);
  return rows;
}

function onboardingOf(user, w, skillsCount, docs) {
  const latest = {};
  const usable = new Set();
  for (const d of docs) {
    // docs đã sắp mới -> cũ
    latest[d.doc_type] ??= d;
    if (d.status === 'pending' || d.status === 'approved') usable.add(d.doc_type);
  }
  const missing = [];
  if (!user.phone) missing.push('Thêm số điện thoại liên hệ');
  if (!skillsCount) missing.push('Chọn ít nhất 1 nhóm dịch vụ nhận làm');
  for (const t of REQUIRED_DOCS) {
    if (usable.has(t)) continue;
    const label = DOC_LABEL[t].startsWith('CCCD') ? DOC_LABEL[t] : DOC_LABEL[t][0].toLowerCase() + DOC_LABEL[t].slice(1);
    missing.push(`${latest[t]?.status === 'rejected' ? 'Tải lại' : 'Tải lên'} ${label}`);
  }
  // Lý do chung của lần từ chối hồ sơ luôn hiện 1 lần ở đầu (kể cả khi giấy tờ không bị đánh dấu riêng).
  // Admin từ chối cả hồ sơ thì mọi giấy tờ cùng mang lý do đó -> không lặp lại theo từng ảnh,
  // chỉ liệt kê thêm ảnh nào có lý do riêng.
  const note = w.verification_status === 'rejected' ? w.verification_note?.trim() || null : null;
  const reasons = Object.values(latest)
    .filter((d) => d.status === 'rejected' && d.reject_reason && d.reject_reason.trim() !== note)
    .map((d) => `${DOC_LABEL[d.doc_type] ?? d.doc_type}: ${d.reject_reason}`);
  if (note) reasons.unshift(`Hồ sơ bị từ chối: ${note}`);

  return {
    verification_status: w.verification_status,
    submitted_at: w.submitted_at,
    has_phone: !!user.phone,
    has_skills: skillsCount > 0,
    documents: Object.fromEntries(DOC_TYPES.map((t) => [t, latest[t]?.status ?? null])),
    reject_reasons: reasons,
    missing,
    can_submit: !missing.length && w.verification_status !== 'approved' && (!w.submitted_at || w.verification_status === 'rejected'),
  };
}

/**
 * Trạng thái hồ sơ xác minh theo góc nhìn của thợ:
 *  approved · pending (đã gửi, chờ admin) · rejected (bị từ chối, sửa rồi gửi lại) · not_submitted (chưa gửi)
 */
export const reviewStateOf = (w) =>
  w.verification_status === 'approved'
    ? 'approved'
    : w.verification_status === 'rejected'
      ? 'rejected'
      : w.submitted_at
        ? 'pending'
        : 'not_submitted';

/** Lý do thợ chưa thể bật nhận đơn (rỗng = được bật). Câu đầu tiên là câu app hiển thị khi bấm bật nhận đơn. */
function blockersOf(user, w, skillsCount) {
  const out = [];
  const state = reviewStateOf(w);
  if (state === 'not_submitted') out.push('Bạn chưa gửi hồ sơ xác minh');
  if (state === 'pending') out.push('Hồ sơ đang chờ quản trị viên duyệt');
  if (state === 'rejected') {
    out.push(`Hồ sơ chưa được duyệt${w.verification_note ? `: ${w.verification_note}` : ''}`);
  }
  if (!user.phone) out.push('Chưa có số điện thoại liên hệ');
  if (!skillsCount) out.push('Chưa chọn nhóm dịch vụ nhận làm');
  return out;
}

const profileOut = (w) => ({
  bio: w.bio,
  experience_years: w.experience_years,
  availability: availabilityOf(w),
  verification_status: w.verification_status,
  verification_note: w.verification_note,
  review_state: reviewStateOf(w),
  submitted_at: w.submitted_at,
  rating_avg: ratingOf(w),
  rating_count: w.rating_count,
  total_jobs: w.total_jobs,
  acceptance_rate: Math.round(acceptanceRate(w.offers_taken, w.offers_missed) * 1000) / 1000,
  // Tỷ lệ thợ tự huỷ sau khi nhận (30 ngày, số thật, không làm mượt) — app thợ hiển thị; chưa nhận đơn nào thì null
  cancel_rate: w.offers_taken ? Math.round((w.offers_cancelled / w.offers_taken) * 1000) / 1000 : null,
  wallet_balance: w.wallet_balance,
  location: locationOf(w),
});

// ── Hồ sơ ───────────────────────────────────────────────────────────────────

export async function me(userId) {
  const { rows: u } = await q(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [userId]);
  const user = u[0];
  const w = await getWorker(pool, userId);
  const [skills, docs, bank] = await Promise.all([skillsOf(pool, userId), documentsOf(pool, userId), getBank(pool, userId)]);
  return {
    user,
    profile: profileOut(w),
    skills,
    documents: docs,
    bank_account: bank,
    onboarding: onboardingOf(user, w, skills.length, docs),
    settings: {
      commission_rate: settings.commissionRate,
      min_withdrawal: settings.minWithdrawal,
      location_max_age_minutes: LOCATION_MAX_AGE_MINUTES,
    },
  };
}

export async function updateProfile(userId, f) {
  if (f.phone !== undefined) {
    const { rows } = await q('SELECT 1 FROM users WHERE phone = $1 AND id <> $2', [f.phone, userId]);
    if (rows.length) throw new AppError(409, 'Số điện thoại đã được dùng cho tài khoản khác');
  }
  await transaction(async (db) => {
    await sql(
      db,
      `UPDATE users SET
         full_name = COALESCE($2, full_name),
         phone = COALESCE($3, phone),
         avatar_url = CASE WHEN $4::boolean THEN $5 ELSE avatar_url END,
         updated_at = NOW()
       WHERE id = $1`,
      [userId, f.full_name ?? null, f.phone ?? null, f.avatar_url !== undefined, f.avatar_url ?? null],
    );
    await getWorker(db, userId);
    await sql(
      db,
      `UPDATE workers SET
         bio = CASE WHEN $2::boolean THEN $3 ELSE bio END,
         experience_years = COALESCE($4, experience_years),
         updated_at = NOW()
       WHERE user_id = $1`,
      [userId, f.bio !== undefined, f.bio ?? null, f.experience_years ?? null],
    );
  });
  return me(userId);
}

/** Chọn nhóm dịch vụ nhận làm: hệ thống chỉ mời thợ những đơn thuộc các nhóm này */
export async function setSkills(userId, categoryIds) {
  const ids = [...new Set(categoryIds)];
  const { rows } = await q('SELECT id FROM service_categories WHERE id = ANY($1::int[]) AND is_active', [ids]);
  if (rows.length !== ids.length) throw new AppError(400, 'Có nhóm dịch vụ không tồn tại hoặc đã ngừng');
  await transaction(async (db) => {
    await getWorker(db, userId);
    await sql(db, 'DELETE FROM worker_skills WHERE worker_id = $1', [userId]);
    await sql(db, 'INSERT INTO worker_skills (worker_id, category_id) SELECT $1, unnest($2::int[])', [userId, ids]);
  });
  return skillsOf(pool, userId);
}

/** Dịch vụ cụ thể của từng nhóm (màn Nhóm dịch vụ của app thợ) */
export async function catalogServices() {
  const { rows } = await q(
    `SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description, s.base_price, s.unit
     FROM services s JOIN service_categories c ON c.id = s.category_id
     WHERE s.is_active AND c.is_active ORDER BY c.sort_order, c.name, s.base_price, s.name`,
  );
  return rows;
}

// ── Giấy tờ xác minh ────────────────────────────────────────────────────────

/**
 * Tải ảnh 1 giấy tờ.
 *  - Ảnh bắt buộc, hồ sơ chưa duyệt: mỗi loại 1 ảnh -> có rồi thì thay ảnh đó (chờ duyệt lại).
 *  - Ảnh bắt buộc, hồ sơ đã duyệt: thêm 1 ảnh mới chờ duyệt bên cạnh ảnh đang dùng (đã có ảnh mới thì thay ảnh mới).
 *  - Chứng chỉ: thêm 1 ảnh (tối đa 5, không tính ảnh bị từ chối).
 */
export async function addDocument(userId, docType, fileUrl) {
  return transaction(async (db, after) => {
    const w = await getWorker(db, userId, true);
    const approved = w.verification_status === 'approved';
    let doc = null;
    if (docType === 'certificate') {
      const { rows } = await sql(
        db,
        "SELECT COUNT(*)::int AS n FROM worker_documents WHERE worker_id = $1 AND doc_type = 'certificate' AND status <> 'rejected'",
        [userId],
      );
      if (rows[0].n >= MAX_CERTIFICATES) throw new AppError(400, `Tối đa ${MAX_CERTIFICATES} ảnh chứng chỉ`);
    } else {
      // Ảnh sẽ bị thay: chưa duyệt -> ảnh hiện có của loại đó; đã duyệt -> ảnh mới chưa được duyệt (nếu có)
      const { rows } = await sql(
        db,
        `UPDATE worker_documents SET file_url = $3, status = 'pending', reject_reason = NULL, reviewed_by = NULL,
                reviewed_at = NULL, created_at = NOW()
         WHERE id = (SELECT id FROM worker_documents WHERE worker_id = $1 AND doc_type = $2 ${approved ? "AND status <> 'approved'" : ''}
                     ORDER BY created_at DESC LIMIT 1)
         RETURNING ${DOC_FIELDS}`,
        [userId, docType, fileUrl],
      );
      doc = rows[0] ?? null;
    }
    if (!doc) {
      const { rows } = await sql(
        db,
        `INSERT INTO worker_documents (worker_id, doc_type, file_url) VALUES ($1, $2, $3) RETURNING ${DOC_FIELDS}`,
        [userId, docType, fileUrl],
      );
      doc = rows[0];
    }
    if (approved) {
      // Thợ đang hoạt động gửi ảnh mới: báo admin duyệt (thợ vẫn nhận đơn bình thường)
      const { rows: u } = await sql(db, 'SELECT full_name FROM users WHERE id = $1', [userId]);
      after(() => notifyAdmins('Thợ cập nhật giấy tờ', `${u[0].full_name} vừa gửi ảnh mới: ${DOC_LABEL[docType]}`, userId));
    }
    return { document: doc, message: `Đã tải lên ${DOC_LABEL[docType]}` };
  });
}

export async function deleteDocument(userId, docId) {
  await transaction(async (db) => {
    const w = await getWorker(db, userId, true);
    const { rows } = await sql(db, 'SELECT doc_type, status FROM worker_documents WHERE id = $1 AND worker_id = $2', [docId, userId]);
    const doc = rows[0];
    if (!doc) throw new AppError(404, 'Không tìm thấy giấy tờ');
    const required = REQUIRED_DOCS.includes(doc.doc_type);
    if (w.verification_status === 'approved' && required && doc.status === 'approved') {
      throw new AppError(400, `${DOC_LABEL[doc.doc_type]} đang dùng cho hồ sơ đã duyệt nên chỉ thay được, không xoá được`);
    }
    await sql(db, 'DELETE FROM worker_documents WHERE id = $1', [docId]);
    // Hồ sơ đang chờ duyệt mà bỏ 1 ảnh bắt buộc: hồ sơ không còn đủ -> phải gửi lại
    if (required && reviewStateOf(w) === 'pending') {
      await sql(db, 'UPDATE workers SET submitted_at = NULL, updated_at = NOW() WHERE user_id = $1', [userId]);
    }
  });
}

async function notifyAdmins(title, body, workerId) {
  const { rows } = await q("SELECT id FROM users WHERE role = 'admin' AND status = 'active'");
  for (const a of rows) await notify(a.id, { title, body, type: 'worker_verification', data: { worker_id: workerId } });
}

export async function submitVerification(userId) {
  await transaction(async (db, after) => {
    const w = await getWorker(db, userId, true);
    const { rows: u } = await sql(db, `SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [userId]);
    const skills = await skillsOf(db, userId);
    const status = onboardingOf(u[0], w, skills.length, await documentsOf(db, userId));
    if (w.verification_status === 'approved') throw new AppError(400, 'Hồ sơ đã được duyệt');
    if (status.missing.length) throw new AppError(400, `Hồ sơ còn thiếu: ${status.missing.join('; ')}`);
    if (!status.can_submit) throw new AppError(400, 'Hồ sơ đã được gửi, vui lòng chờ duyệt');
    await sql(
      db,
      "UPDATE workers SET submitted_at = NOW(), verification_status = 'pending', updated_at = NOW() WHERE user_id = $1",
      [userId],
    );
    after(() => notifyAdmins('Hồ sơ thợ chờ duyệt', `${u[0].full_name} vừa gửi hồ sơ xác minh`, userId));
  });
  return me(userId);
}

// ── Tài khoản ngân hàng ─────────────────────────────────────────────────────

export async function setBank(userId, { bank_name, account_number, account_holder }) {
  await getWorker(pool, userId);
  await q(
    `UPDATE workers SET bank_name = $2, bank_account_number = $3, bank_account_holder = $4,
            bank_updated_at = NOW(), updated_at = NOW()
     WHERE user_id = $1`,
    [userId, bank_name, account_number, account_holder],
  );
  return getBank(pool, userId);
}

// ── Bật/tắt nhận đơn, vị trí ────────────────────────────────────────────────

/** Lưu vị trí mới nhất; trả về đơn thợ đang làm (nếu có) để đẩy vị trí cho khách của đơn đó theo dõi */
async function applyLocation(db, userId, lat, lng) {
  await sql(
    db,
    `UPDATE workers SET current_location = ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography,
            location_updated_at = NOW(), updated_at = NOW()
     WHERE user_id = $1`,
    [userId, lat, lng],
  );
  const { rows } = await sql(db, 'SELECT id, customer_id FROM orders WHERE worker_id = $1 AND status = ANY($2::order_status[]) LIMIT 1', [
    userId,
    OPEN_JOB_STATUSES,
  ]);
  return rows[0] ?? null;
}

export async function updateLocation(userId, lat, lng) {
  const job = await transaction(async (db) => {
    await getWorker(db, userId);
    return applyLocation(db, userId, lat, lng);
  });
  const updatedAt = new Date();
  if (job) emitToUser(job.customer_id, 'worker:location', { order_id: Number(job.id), lat, lng, updated_at: updatedAt });
  return { latitude: lat, longitude: lng, location_updated_at: updatedAt };
}

export async function setAvailability(userId, online, coords) {
  return transaction(async (db, after) => {
    await getWorker(db, userId, true);
    let job = null;
    if (coords) job = await applyLocation(db, userId, coords.latitude, coords.longitude);
    if (online) {
      const { rows: u } = await sql(db, 'SELECT phone FROM users WHERE id = $1', [userId]);
      const w = await getWorker(db, userId);
      const skills = await skillsOf(db, userId);
      const problems = blockersOf(u[0], w, skills.length);
      if (problems.length) throw new AppError(400, problems[0]);
      if (!isLocationFresh(w)) throw new AppError(400, 'Cần bật định vị để nhận đơn quanh bạn');
      await sql(db, 'UPDATE workers SET is_online = TRUE, updated_at = NOW() WHERE user_id = $1', [userId]);
    } else {
      await sql(db, 'UPDATE workers SET is_online = FALSE, updated_at = NOW() WHERE user_id = $1', [userId]);
      await closeWorkerOffers(db, after, userId);
    }
    if (job && coords) {
      after(() =>
        emitToUser(job.customer_id, 'worker:location', { order_id: Number(job.id), lat: coords.latitude, lng: coords.longitude, updated_at: new Date() }),
      );
    }
    const w = await getWorker(db, userId);
    return {
      availability: availabilityOf(w),
      location_fresh: isLocationFresh(w),
      message: online ? 'Đã bật nhận đơn' : 'Đã tắt nhận đơn',
    };
  });
}

/**
 * Admin bỏ duyệt / từ chối hồ sơ: tắt nhận đơn và thu hồi lời mời đang chờ, để app không còn
 * hiện "Đang nhận đơn" với một thợ đã bị chặn (bộ ghép vốn đã bỏ qua thợ chưa duyệt).
 * Việc đang làm dở (nếu có) vẫn giữ để thợ làm nốt với khách.
 */
export async function onVerificationRevoked(userId) {
  return transaction(async (db, after) => {
    await sql(db, 'UPDATE workers SET is_online = FALSE, updated_at = NOW() WHERE user_id = $1', [userId]);
    await closeWorkerOffers(db, after, userId);
  });
}

// ── Trang chủ ───────────────────────────────────────────────────────────────

export async function home(userId, { currentOffer, jobItems }) {
  const { rows: u } = await q(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [userId]);
  const w = await getWorker(pool, userId);
  const today = vnDayStart();
  const [skills, todayStats, weekStats, unread, open, offer] = await Promise.all([
    skillsOf(pool, userId),
    incomeBetween(userId, today, today + DAY),
    incomeBetween(userId, today - 6 * DAY, today + DAY),
    q('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT is_read', [userId]),
    // Mỗi thợ giữ tối đa 1 đơn chưa xong
    q('SELECT id FROM orders WHERE worker_id = $1 AND status = ANY($2::order_status[]) ORDER BY accepted_at DESC LIMIT 1', [
      userId,
      OPEN_JOB_STATUSES,
    ]),
    currentOffer(userId),
  ]);
  const [active] = open.rows.length ? await jobItems(userId, [open.rows[0].id]) : [];
  const problems = blockersOf(u[0], w, skills.length);
  const rating = ratingOf(w);
  return {
    availability: availabilityOf(w),
    verification_status: w.verification_status,
    verification_note: w.verification_note,
    review_state: reviewStateOf(w),
    can_go_online: !problems.length,
    blockers: problems,
    location_fresh: isLocationFresh(w),
    today: todayStats,
    week: weekStats,
    rating_avg: rating,
    rating_count: w.rating_count,
    wallet_balance: w.wallet_balance,
    current_offer: offer,
    active_job: active ?? null,
    unread_notifications: unread.rows[0].n,
    location: locationOf(w),
  };
}
