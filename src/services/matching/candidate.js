/**
 * Bước 1 của ghép cặp: lọc thợ có thể nhận 1 đơn — đúng 1 câu SQL (PostGIS).  [B]
 *
 * Thợ được xét khi:
 *   - hồ sơ đã duyệt, tài khoản hoạt động, đang bật nhận đơn
 *   - làm đúng nhóm dịch vụ của đơn (worker_skills)
 *   - cách nhà khách không quá 10 km (ST_DWithin, dùng chỉ mục GiST) và vị trí gửi lên trong 10 phút gần đây
 *   - không bận (không có đơn chưa xong), không đang giữ lời mời khác, chưa từng được mời đơn này
 * Trả kèm số liệu để chấm điểm ở bước 2 (algorithms/scoring.js).
 */
import { sql } from '../../config/db.js';
import { RADIUS_KM } from '../../algorithms/scoring.js';
import { BUSY_SQL } from '../worker/state.js';

export const LOCATION_MAX_AGE_MINUTES = 10;

export async function findCandidates(db, orderId) {
  const { rows } = await sql(
    db,
    `WITH o AS (
       SELECT o.id, o.location, s.category_id FROM orders o JOIN services s ON s.id = o.service_id WHERE o.id = $1
     )
     SELECT w.user_id AS id, u.full_name,
            ST_Distance(w.current_location, o.location)::float8 AS distance_m,
            w.rating_avg::float8 AS rating_avg, w.rating_count,
            -- Kinh nghiệm: số đơn thợ đã hoàn thành thuộc cùng nhóm dịch vụ với đơn này (hệ thống tự ghi)
            (SELECT COUNT(*) FROM orders x JOIN services xs ON xs.id = x.service_id
              WHERE x.worker_id = w.user_id AND x.status = 'completed' AND xs.category_id = o.category_id)::int AS jobs_in_category,
            -- Lời mời 30 ngày gần nhất: giữ (nhận, không tự huỷ) · tự huỷ (nhận rồi huỷ) · bỏ lỡ (bỏ qua / hết giờ)
            f30.offers_kept, f30.offers_cancelled, f30.offers_missed,
            -- Đơn hôm nay (theo giờ Việt Nam), không tính đơn bị huỷ
            (SELECT COUNT(*) FROM orders x WHERE x.worker_id = w.user_id AND x.status <> 'cancelled'
               AND x.created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')::int AS jobs_today
     FROM o
     JOIN worker_skills ws ON ws.category_id = o.category_id
     JOIN workers w ON w.user_id = ws.worker_id
     JOIN users u ON u.id = w.user_id
     CROSS JOIN LATERAL (
       SELECT COUNT(*) FILTER (WHERE f.status = 'accepted')::int AS offers_kept,
              COUNT(*) FILTER (WHERE f.status = 'cancelled')::int AS offers_cancelled,
              COUNT(*) FILTER (WHERE f.status IN ('rejected', 'expired'))::int AS offers_missed
       FROM order_offers f WHERE f.worker_id = w.user_id AND f.offered_at >= NOW() - interval '30 days'
     ) f30
     WHERE w.verification_status = 'approved' AND u.status = 'active' AND w.is_online
       AND ST_DWithin(w.current_location, o.location, $2 * 1000)
       AND w.location_updated_at >= NOW() - make_interval(mins => $3)
       AND NOT ${BUSY_SQL}
       AND NOT EXISTS (SELECT 1 FROM order_offers f WHERE f.worker_id = w.user_id AND f.status = 'offered')
       AND NOT EXISTS (SELECT 1 FROM order_offers f WHERE f.worker_id = w.user_id AND f.order_id = o.id)`,
    [orderId, RADIUS_KM, LOCATION_MAX_AGE_MINUTES],
  );
  return rows;
}
