/**
 * Bộ điều phối đơn: đưa thuật toán ghép cặp vào vận hành thật.  [B]
 *
 *   khách đặt đơn (status 'matching') ─> mỗi 2 giây: Lọc -> Chấm điểm -> Chọn (đơn đặt trước xét trước) ─> lời mời 60 giây
 *                 ^                                                                              │
 *                 └── thợ Bỏ qua / hết giờ (không mời lại thợ đó) ──────────────────── thợ Nhận -> 'accepted'
 *   quá 15 phút kể từ lúc bắt đầu tìm thợ mà chưa ai nhận -> hệ thống huỷ đơn, báo khách
 *
 * Hàng đợi chính là các đơn 'matching' chưa có lời mời nào đang chờ trả lời; không có bảng hàng đợi riêng.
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

export const OFFER_SECONDS = 60; // thời gian thợ trả lời lời mời
export const MAX_WAIT_MINUTES = 15; // chờ thợ tối đa rồi huỷ đơn

const emitOfferClosed = (rows) => {
  for (const r of rows) emitToUser(Number(r.worker_id), 'offer:closed', { offer_id: Number(r.id), order_id: Number(r.order_id) });
};

// ═════════════════════════════════════════════════════════════════════════
// 1 nhịp ghép: Lọc -> Chấm điểm -> Chia đơn
// ═════════════════════════════════════════════════════════════════════════

/** Đơn đang chờ ghép: 'matching', chưa có thợ, không còn lời mời nào đang chờ thợ trả lời */
async function loadWaiting(db) {
  const { rows } = await sql(
    db,
    `SELECT o.id, o.code, o.customer_id, o.estimated_price, s.name AS service_name
     FROM orders o JOIN services s ON s.id = o.service_id
     WHERE o.status = 'matching' AND o.worker_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM order_offers f WHERE f.order_id = o.id AND f.status = 'offered')
     ORDER BY o.id
     FOR UPDATE OF o SKIP LOCKED`,
  );
  return rows;
}

/** Gửi lời mời cho thợ sw (đã chấm điểm, sw.rank = hạng trong danh sách ứng viên của đơn) */
async function sendOffer(db, after, order, sw) {
  const { rows } = await sql(
    db,
    `INSERT INTO order_offers (order_id, worker_id, score, distance_km, rank_position, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(secs => $6))
     RETURNING id, expires_at`,
    [order.id, sw.id, sw.score.toFixed(5), (sw.distance_m / 1000).toFixed(3), sw.rank, OFFER_SECONDS],
  );
  const offer = rows[0];
  after(async () => {
    const price = Number(order.estimated_price);
    await notify(sw.id, {
      title: `Đơn mới: ${order.service_name}`,
      body: `${(sw.distance_m / 1000).toFixed(1)} km · thực nhận ~${money(price - commissionOf(price))}`,
      type: 'offer',
      data: { order_id: order.id, offer_id: offer.id },
    });
    emitToUser(sw.id, 'offer:new', { offer_id: offer.id, order_id: order.id, expires_at: offer.expires_at });
  });
}

/**
 * Một lượt ghép (tham lam): xét các đơn đang chờ theo thứ tự đặt (đặt trước xét trước).
 * Mỗi đơn: Lọc thợ hợp lệ -> Chấm điểm -> mời thợ điểm cao nhất chưa được mời trong lượt này.
 * Đơn chưa có thợ thì xét lại ở nhịp sau.
 */
export async function runRound() {
  return transaction(async (db, after) => {
    const orders = await loadWaiting(db); // các đơn đang chờ, đặt trước đứng trước
    const taken = new Set(); // thợ đã được mời trong lượt này (mỗi thợ chỉ giữ 1 lời mời)
    let assigned = 0;
    for (const order of orders) {
      const ranked = rankCandidates(await findCandidates(db, order.id)); // Lọc + Chấm điểm, điểm cao đứng đầu
      const best = ranked.find((c) => !taken.has(Number(c.id))); // thợ điểm cao nhất còn rảnh
      if (!best) continue; // chưa có thợ nào -> nhịp sau xét lại
      taken.add(Number(best.id));
      await sendOffer(db, after, order, best);
      assigned += 1;
    }
    return { orders: orders.length, assigned };
  });
}

// ═════════════════════════════════════════════════════════════════════════
// Hết giờ, quá hạn
// ═════════════════════════════════════════════════════════════════════════

/** Lời mời quá 60 giây chưa trả lời -> expired; đơn được xét lại ngay ở nhịp này */
export async function expireOffers() {
  const { rows } = await sql(
    pool,
    `UPDATE order_offers SET status = 'expired', responded_at = NOW()
     WHERE status = 'offered' AND expires_at <= NOW()
     RETURNING id, order_id, worker_id`,
  );
  emitOfferClosed(rows);
  return rows.length;
}

/** Đơn chờ quá 15 phút (tính từ lần gần nhất bắt đầu tìm thợ) mà chưa có thợ nhận -> huỷ, báo khách */
export async function cancelOverdue() {
  return transaction(async (db, after) => {
    const { rows } = await sql(
      db,
      `SELECT o.id, o.code, o.customer_id FROM orders o
       WHERE o.status = 'matching' AND o.worker_id IS NULL
         AND (SELECT MAX(h.created_at) FROM order_status_history h WHERE h.order_id = o.id AND h.to_status = 'matching')
             <= NOW() - make_interval(mins => $1)
       FOR UPDATE OF o SKIP LOCKED`,
      [MAX_WAIT_MINUTES],
    );
    const reason = 'Hệ thống: chưa tìm được thợ phù hợp trong thời gian chờ';
    for (const o of rows) {
      await sql(db, "UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = $2, updated_at = NOW() WHERE id = $1", [
        o.id,
        reason,
      ]);
      await addHistory(db, o.id, 'matching', 'cancelled', null, reason);
      const closed = await closeOrderOffers(db, o.id);
      after(async () => {
        emitOfferClosed(closed);
        emitOrderUpdated({ ...o, status: 'cancelled', worker_id: null });
        await notify(o.customer_id, {
          title: 'Chưa tìm được thợ',
          body: `Rất tiếc, đơn ${o.code} chưa có thợ phù hợp nhận. Bạn vui lòng đặt lại sau ít phút.`,
          type: 'order',
          data: { order_id: o.id },
        });
      });
    }
    return rows.length;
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
    [orderId],
  );
  return rows;
}

// ═════════════════════════════════════════════════════════════════════════
// Thợ trả lời lời mời
// ═════════════════════════════════════════════════════════════════════════

/** Thợ bấm Nhận. Ai bấm trước (khoá dòng đơn) người đó được. Trả về id đơn. */
export async function acceptOffer(workerId, offerId) {
  const outcome = await transaction(async (db, after) => {
    const { rows: found } = await sql(db, 'SELECT order_id FROM order_offers WHERE id = $1 AND worker_id = $2', [offerId, workerId]);
    if (!found[0]) throw new AppError(404, 'Không tìm thấy lời mời nhận đơn');

    // Khoá đơn trước rồi mới khoá lời mời (cùng thứ tự với luồng huỷ) để tránh deadlock
    const { rows: orows } = await sql(db, 'SELECT id, code, status, worker_id, customer_id FROM orders WHERE id = $1 FOR UPDATE', [
      found[0].order_id,
    ]);
    const order = orows[0];
    const { rows: frows } = await sql(db, 'SELECT status, expires_at <= NOW() AS is_expired FROM order_offers WHERE id = $1 FOR UPDATE', [
      offerId,
    ]);
    const offer = frows[0];

    if (offer.status !== 'offered') return { error: [409, 'Lời mời này đã hết hiệu lực'] };
    if (offer.is_expired) {
      await sql(db, "UPDATE order_offers SET status = 'expired', responded_at = NOW() WHERE id = $1", [offerId]);
      return { error: [409, 'Đã hết thời gian nhận đơn'] };
    }
    if (order.status !== 'matching' || order.worker_id) {
      await sql(db, "UPDATE order_offers SET status = 'closed', responded_at = NOW() WHERE id = $1", [offerId]);
      return { error: [409, 'Đơn đã có thợ khác nhận hoặc khách đã huỷ'] };
    }
    const { rows: busy } = await sql(db, 'SELECT 1 FROM orders WHERE worker_id = $1 AND status = ANY($2::order_status[])', [
      workerId,
      OPEN_JOB_STATUSES,
    ]);
    if (busy.length) throw new AppError(409, 'Bạn đang có việc chưa xong, hãy hoàn thành trước khi nhận đơn mới');

    await sql(db, "UPDATE orders SET worker_id = $2, status = 'accepted', accepted_at = NOW(), updated_at = NOW() WHERE id = $1", [
      order.id,
      workerId,
    ]);
    await addHistory(db, order.id, 'matching', 'accepted', workerId, 'Thợ nhận đơn');
    await sql(db, "UPDATE order_offers SET status = 'accepted', responded_at = NOW() WHERE id = $1", [offerId]);
    const { rows: me } = await sql(db, 'SELECT full_name FROM users WHERE id = $1', [workerId]);

    after(async () => {
      emitOrderUpdated({ ...order, worker_id: workerId, status: 'accepted' });
      await notify(order.customer_id, {
        title: 'Thợ đã nhận đơn',
        body: `${me[0].full_name} đã nhận đơn ${order.code}`,
        type: 'order',
        data: { order_id: order.id },
      });
    });
    return { orderId: order.id };
  });
  if (outcome.error) throw new AppError(...outcome.error);
  return outcome.orderId;
}

/** Thợ bấm Bỏ qua: nhịp kế tiếp mời thợ khác (không mời lại thợ này) */
export async function rejectOffer(workerId, offerId) {
  const { rows } = await sql(
    pool,
    `UPDATE order_offers SET status = 'rejected', responded_at = NOW()
     WHERE id = $1 AND worker_id = $2 AND status = 'offered' RETURNING id`,
    [offerId, workerId],
  );
  if (!rows.length) {
    const { rows: exists } = await sql(pool, 'SELECT 1 FROM order_offers WHERE id = $1 AND worker_id = $2', [offerId, workerId]);
    if (!exists.length) throw new AppError(404, 'Không tìm thấy lời mời nhận đơn');
    // đã hết giờ / đơn đã có người nhận: coi như đã bỏ qua
  }
}

/** Thợ tắt nhận đơn (hoặc bị bỏ duyệt): đóng lời mời đang chờ của thợ để đơn đi tiếp (không tính là bỏ lỡ) */
export async function closeWorkerOffers(db, after, workerId) {
  const { rows } = await sql(
    db,
    `UPDATE order_offers SET status = 'closed', responded_at = NOW()
     WHERE worker_id = $1 AND status = 'offered' RETURNING id, order_id, worker_id`,
    [workerId],
  );
  after(() => emitOfferClosed(rows));
}

/** Thợ huỷ khi chưa tới nơi: đơn quay lại tìm thợ khác (không mời lại thợ này), có thêm 15 phút chờ */
export async function requeueAfterWorkerCancel(db, after, order, workerId, reason) {
  await sql(
    db,
    "UPDATE order_offers SET status = 'cancelled', cancel_reason = $3, responded_at = NOW() WHERE order_id = $1 AND worker_id = $2",
    [order.id, workerId, reason],
  );
  await sql(db, "UPDATE orders SET worker_id = NULL, status = 'matching', accepted_at = NULL, updated_at = NOW() WHERE id = $1", [order.id]);
  await addHistory(db, order.id, order.status, 'matching', workerId, `Thợ huỷ nhận đơn: ${reason}`);
  after(async () => {
    emitOrderUpdated({ ...order, status: 'matching', worker_id: null });
    emitToUser(workerId, 'order:updated', { order_id: Number(order.id), status: 'matching' });
    await notify(order.customer_id, {
      title: 'Thợ đã huỷ nhận đơn',
      body: `Đơn ${order.code}: thợ không thể đến (${reason}). Hệ thống đang tìm thợ khác cho bạn.`,
      type: 'order',
      data: { order_id: order.id },
    });
  });
}
