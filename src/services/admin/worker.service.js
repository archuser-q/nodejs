import { pool, query } from '../../config/db.js';
import { AppError } from '../../utils/AppError.js';
import { BUSY_SQL } from '../worker/state.js'; // [B] "đang bận" tính từ đơn chưa xong
import { acceptanceRate } from '../../algorithms/scoring.js'; // [B]

// Hồ sơ cần admin xử lý: đã bấm "Gửi hồ sơ" và đang chờ duyệt, hoặc thợ đã duyệt nhưng gửi giấy tờ mới
const NEEDS_REVIEW = `((w.verification_status = 'pending' AND w.submitted_at IS NOT NULL)
  OR (w.verification_status = 'approved' AND EXISTS (
        SELECT 1 FROM worker_documents d WHERE d.worker_id = w.user_id AND d.status = 'pending')))`;

export const listWorkers = async ({ search, verification, status, review, page, pageSize }) => {
  const params = [];
  const conditions = [`u.role = 'worker'`];

  if (status) {
    params.push(status);
    conditions.push(`u.status = $${params.length}`);
  } else {
    conditions.push(`u.status <> 'deleted'`);
  }

  if (verification) {
    params.push(verification);
    conditions.push(`w.verification_status = $${params.length}`);
  }

  if (review === 'needed') conditions.push(NEEDS_REVIEW);

  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    conditions.push(`(u.full_name ILIKE ${p} OR u.email ILIKE ${p} OR u.phone ILIKE ${p})`);
  }

  params.push(pageSize, (page - 1) * pageSize);

  const { rows } = await query(
    `SELECT u.id, u.full_name, u.phone, u.email, u.avatar_url, u.status, u.created_at,
            w.verification_status, w.submitted_at, w.is_online, ${BUSY_SQL} AS is_busy, w.experience_years, w.total_jobs,
            (SELECT COUNT(*) FROM worker_documents d WHERE d.worker_id = w.user_id AND d.status = 'pending')::int AS pending_docs,
            ${NEEDS_REVIEW} AS needs_review,
            w.rating_avg::float8 AS rating_avg, w.rating_count,
            COALESCE((SELECT array_agg(c.name ORDER BY c.name)
                      FROM worker_skills ws JOIN service_categories c ON c.id = ws.category_id
                      WHERE ws.worker_id = u.id), '{}') AS skills,
            COUNT(*) OVER()::int AS total
     FROM users u
     JOIN workers w ON w.user_id = u.id
     WHERE ${conditions.join(' AND ')}
     -- hồ sơ cần duyệt lên đầu, gửi trước duyệt trước; còn lại mới đăng ký lên trước
     ORDER BY ${NEEDS_REVIEW} DESC, w.submitted_at ASC NULLS LAST, u.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  const total = rows[0]?.total ?? 0;
  return { items: rows.map(({ total, ...worker }) => worker), total };
};

export const getWorkerDetail = async (id) => {
  const [profile, skills, documents, stats, reviews, bank] = await Promise.all([
    query(
      `SELECT u.id, u.full_name, u.phone, u.email, u.avatar_url, u.status, u.created_at, u.last_login_at,
              w.bio, w.experience_years, w.verification_status, w.verification_note, w.verified_at, w.submitted_at,
              vb.full_name AS verified_by_name, ${BUSY_SQL} AS is_busy, w.location_updated_at,
              w.is_online, w.rating_avg::float8 AS rating_avg, w.rating_count,
              w.total_jobs, w.wallet_balance::float8 AS wallet_balance,
              -- [B] tỷ lệ nhận đơn 30 ngày (cùng công thức tiêu chí "Nhận đơn" của ghép cặp)
              (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
                 AND f.status IN ('accepted', 'cancelled'))::int AS offers_taken,
              (SELECT COUNT(*) FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
                 AND f.status IN ('rejected', 'expired'))::int AS offers_missed
       FROM users u JOIN workers w ON w.user_id = u.id
       LEFT JOIN users vb ON vb.id = w.verified_by
       WHERE u.id = $1 AND u.role = 'worker'`,
      [id],
    ),
    query(
      `SELECT c.id, c.name
       FROM worker_skills ws JOIN service_categories c ON c.id = ws.category_id
       WHERE ws.worker_id = $1 ORDER BY c.name`,
      [id],
    ),
    // [B] Ảnh bắt buộc: bản mới nhất của mỗi loại là bản hiện tại; thợ đã duyệt gửi ảnh mới thì ảnh cũ thành "Bản cũ"
    // (vẫn hiệu lực tới khi admin duyệt ảnh mới). Chứng chỉ: ảnh nào cũng là bản hiện tại.
    query(
      `SELECT d.id, d.doc_type, d.file_url, d.status, d.reject_reason, d.created_at, d.reviewed_at,
              r.full_name AS reviewed_by_name,
              (d.doc_type = 'certificate' OR NOT EXISTS (
                 SELECT 1 FROM worker_documents n WHERE n.worker_id = d.worker_id AND n.doc_type = d.doc_type
                   AND (n.created_at, n.id) > (d.created_at, d.id))) AS is_current
       FROM worker_documents d
       LEFT JOIN users r ON r.id = d.reviewed_by
       WHERE d.worker_id = $1
       ORDER BY array_position(ARRAY['id_card_front','id_card_back','portrait','certificate']::text[], d.doc_type::text),
                d.created_at DESC, d.id DESC`,
      [id],
    ),
    query(
      `SELECT COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_orders,
              COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_orders,
              COALESCE(SUM(final_price) FILTER (WHERE status = 'completed'), 0)::float8 AS total_revenue,
              -- Khiếu nại của khách về đơn của thợ
              (SELECT COUNT(*) FROM complaints c JOIN orders o ON o.id = c.order_id
                 WHERE o.worker_id = $1)::int AS customer_complaints,
              (SELECT COUNT(*) FROM complaints c JOIN orders o ON o.id = c.order_id
                 WHERE o.worker_id = $1 AND c.status IN ('open', 'processing'))::int AS open_issues
       FROM orders WHERE worker_id = $1`,
      [id],
    ),
    query(
      `SELECT r.id, r.rating, r.comment, r.created_at, u.full_name AS customer_name
       FROM reviews r JOIN users u ON u.id = r.customer_id
       WHERE r.worker_id = $1 ORDER BY r.created_at DESC LIMIT 5`,
      [id],
    ),
    query(
      // [B] ngân hàng của thợ lưu ngay trong bảng workers
      `SELECT bank_name, bank_account_number AS account_number, bank_account_holder AS account_holder,
            bank_updated_at AS updated_at
     FROM workers WHERE user_id = $1 AND bank_name IS NOT NULL`,
      [id],
    ),
  ]);

  if (!profile.rows[0]) throw new AppError(404, 'Không tìm thấy thợ');
  const { offers_taken, offers_missed, ...worker } = profile.rows[0];

  return {
    worker: { ...worker, acceptance_rate: acceptanceRate(offers_taken, offers_missed) },
    skills: skills.rows,
    documents: documents.rows,
    stats: stats.rows[0],
    recentReviews: reviews.rows,
    bankAccount: bank.rows[0] ?? null,
  };
};

const DOC_LABEL = {
  id_card_front: 'CCCD mặt trước',
  id_card_back: 'CCCD mặt sau',
  portrait: 'Ảnh chân dung',
  certificate: 'Chứng chỉ',
};

// [B] Mỗi loại ảnh bắt buộc chỉ giữ 1 ảnh đã duyệt: ảnh mới được duyệt thì xoá ảnh cũ cùng loại
const dropReplacedDocs = (client, workerId) =>
  client.query(
    `DELETE FROM worker_documents d
     WHERE d.worker_id = $1 AND d.doc_type <> 'certificate'
       AND EXISTS (SELECT 1 FROM worker_documents n WHERE n.worker_id = d.worker_id AND n.doc_type = d.doc_type
                     AND n.status = 'approved' AND (n.created_at, n.id) > (d.created_at, d.id))`,
    [workerId],
  );
// Trùng với REQUIRED_DOCS của app thợ (services/worker/profile.service.js)
const REQUIRED_DOCS = ['id_card_front', 'id_card_back', 'portrait'];

const lockWorker = async (client, id) => {
  const { rows } = await client.query(
    `SELECT w.user_id AS id, w.verification_status, w.submitted_at
     FROM workers w JOIN users u ON u.id = w.user_id
     WHERE w.user_id = $1 AND u.role = 'worker' FOR UPDATE OF w`,
    [id],
  );
  if (!rows[0]) throw new AppError(404, 'Không tìm thấy thợ');
  return rows[0];
};

/**
 * Duyệt / từ chối cả hồ sơ.
 *  - Duyệt: duyệt luôn các giấy tờ đang chờ; mỗi giấy bắt buộc phải có ít nhất 1 bản đã duyệt.
 *  - Từ chối: chỉ đổi trạng thái hồ sơ + ghi lý do chung. Giấy tờ hợp lệ giữ nguyên,
 *    giấy nào sai thì admin từ chối riêng giấy đó (reviewDocument) để thợ chỉ phải tải lại đúng giấy đó.
 */
export const reviewWorker = async (id, adminId, status, note) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockWorker(client, id);

    if (status === 'approved') {
      await client.query(
        `UPDATE worker_documents
         SET status = 'approved', reviewed_by = $2, reviewed_at = NOW(), reject_reason = NULL
         WHERE worker_id = $1 AND status = 'pending'`,
        [id, adminId],
      );
      await dropReplacedDocs(client, id);
      const { rows: ok } = await client.query(
        `SELECT DISTINCT doc_type::text AS doc_type FROM worker_documents WHERE worker_id = $1 AND status = 'approved'`,
        [id],
      );
      const have = new Set(ok.map((r) => r.doc_type));
      const missing = REQUIRED_DOCS.filter((t) => !have.has(t)).map((t) => DOC_LABEL[t]);
      if (missing.length) throw new AppError(400, `Chưa duyệt được: còn thiếu giấy tờ hợp lệ (${missing.join(', ')})`);
    }

    const { rows } = await client.query(
      `UPDATE workers
       SET verification_status = $2, verification_note = $3, verified_at = NOW(), verified_by = $4, updated_at = NOW()
       WHERE user_id = $1
       RETURNING user_id AS id, verification_status`,
      [id, status, status === 'rejected' ? note : null, adminId],
    );

    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Duyệt / từ chối từng giấy tờ. Trả về giấy tờ + trạng thái hồ sơ hiện tại để controller quyết định có báo thợ không
 * (hồ sơ đang chờ duyệt thì đợi admin chốt cả hồ sơ mới báo; thợ đã duyệt gửi giấy mới thì báo ngay).
 */
export const reviewDocument = async (workerId, docId, adminId, status, reason) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const worker = await lockWorker(client, workerId);

    const { rows } = await client.query(
      `UPDATE worker_documents
       SET status = $3, reject_reason = $4, reviewed_by = $5, reviewed_at = NOW()
       WHERE id = $1 AND worker_id = $2
       RETURNING id, doc_type, file_url, status, reject_reason, created_at, reviewed_at`,
      [docId, workerId, status, status === 'rejected' ? reason : null, adminId],
    );
    if (!rows[0]) throw new AppError(404, 'Không tìm thấy giấy tờ');
    if (status === 'approved') await dropReplacedDocs(client, workerId);

    // Thợ đang hoạt động mà giấy bắt buộc không còn bản nào hợp lệ -> không còn đủ điều kiện (vd. CCCD giả)
    if (worker.verification_status === 'approved' && status === 'rejected' && REQUIRED_DOCS.includes(rows[0].doc_type)) {
      const { rows: left } = await client.query(
        `SELECT 1 FROM worker_documents WHERE worker_id = $1 AND doc_type = $2 AND status = 'approved' LIMIT 1`,
        [workerId, rows[0].doc_type],
      );
      if (!left.length) {
        throw new AppError(400, `Đây là ${DOC_LABEL[rows[0].doc_type]} hợp lệ duy nhất của thợ. Muốn huỷ tư cách thợ, hãy từ chối cả hồ sơ hoặc khoá tài khoản`);
      }
    }

    await client.query('COMMIT');
    return { document: rows[0], label: DOC_LABEL[rows[0].doc_type] ?? 'Giấy tờ', verification_status: worker.verification_status };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// Nhóm đơn của 1 thợ trong hồ sơ: đang làm / đã hoàn thành / đã huỷ
const ORDER_GROUPS = {
  active: { statuses: ['accepted', 'on_the_way', 'arrived', 'in_progress'], order: 'o.accepted_at DESC NULLS LAST' },
  completed: { statuses: ['completed'], order: 'o.completed_at DESC NULLS LAST' },
  cancelled: { statuses: ['cancelled'], order: 'o.cancelled_at DESC NULLS LAST' },
};

export const listWorkerOrders = async (id, { group, page, pageSize }) => {
  const g = ORDER_GROUPS[group];
  const [list, counts] = await Promise.all([
    query(
      `SELECT o.id, o.code, o.status, o.address_text, o.created_at, o.accepted_at,
              o.completed_at, o.cancelled_at, o.cancel_reason,
              COALESCE(o.final_price, o.estimated_price)::float8 AS price,
              o.commission_amount::float8 AS commission_amount,
              s.name AS service_name, c.full_name AS customer_name,
              r.rating, r.comment AS review_comment,
              COUNT(*) OVER()::int AS total
       FROM orders o
       JOIN services s ON s.id = o.service_id
       JOIN users c ON c.id = o.customer_id
       LEFT JOIN reviews r ON r.order_id = o.id
       WHERE o.worker_id = $1 AND o.status = ANY($2::order_status[])
       ORDER BY ${g.order}, o.id DESC
       LIMIT $3 OFFSET $4`,
      [id, g.statuses, pageSize, (page - 1) * pageSize],
    ),
    query(
      `SELECT COUNT(*) FILTER (WHERE status = ANY($2::order_status[]))::int AS active,
              COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
              COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
       FROM orders WHERE worker_id = $1`,
      [id, ORDER_GROUPS.active.statuses],
    ),
  ]);
  return {
    items: list.rows.map(({ total, ...o }) => o),
    total: list.rows[0]?.total ?? 0,
    counts: counts.rows[0],
  };
};

/** Toàn bộ đánh giá của thợ (phân trang, lọc theo số sao) + phân bố số sao */
export const listWorkerReviews = async (id, { rating, page, pageSize }) => {
  const [list, dist] = await Promise.all([
    query(
      `SELECT r.id, r.rating, r.comment, r.image_urls, r.created_at,
              o.id AS order_id, o.code AS order_code, s.name AS service_name, u.full_name AS customer_name,
              COUNT(*) OVER()::int AS total
       FROM reviews r
       JOIN users u ON u.id = r.customer_id
       JOIN orders o ON o.id = r.order_id
       JOIN services s ON s.id = o.service_id
       WHERE r.worker_id = $1 AND ($2::int IS NULL OR r.rating = $2)
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT $3 OFFSET $4`,
      [id, rating ?? null, pageSize, (page - 1) * pageSize],
    ),
    query(
      `SELECT rating, COUNT(*)::int AS count FROM reviews WHERE worker_id = $1 GROUP BY rating`,
      [id],
    ),
  ]);
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const d of dist.rows) distribution[d.rating] = d.count;
  const count = Object.values(distribution).reduce((s, n) => s + n, 0);
  const sum = Object.entries(distribution).reduce((s, [k, n]) => s + Number(k) * n, 0);
  return {
    items: list.rows.map(({ total, ...r }) => r),
    total: list.rows[0]?.total ?? 0,
    summary: { count, average: count ? Math.round((sum / count) * 100) / 100 : null, distribution },
  };
};
