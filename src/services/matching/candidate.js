/**
 * Bước 1 của ghép cặp: lọc thợ có thể nhận 1 đơn bằng 1 câu SQL (PostGIS).
 *
 * Thợ được xét khi:
 *   - hồ sơ đã duyệt, tài khoản hoạt động, đang bật nhận đơn
 *   - làm đúng nhóm dịch vụ của đơn (worker_skills)
 *   - cách nhà khách không quá 10 km (ST_DWithin) và vị trí gửi lên trong 10 phút gần đây
 *   - không bận (không có đơn chưa xong), không đang giữ lời mời khác, chưa từng được mời đơn này
 * Trả kèm số liệu để chấm điểm ở bước 2 (algorithms/scoring.js).
 */
import { sql } from '../../config/db.js';
import { RADIUS_KM } from '../../algorithms/scoring.js';
import { BUSY_SQL } from '../worker/state.js';

export const LOCATION_MAX_AGE_MINUTES = 10; //vị trí cũ hơn 10 phút coi như thợ mất kết nối -> không mời. Muốn đổi thì sửa số này (setAvailability trong profile.service.js cũng dùng)

// ===== HÀM findCandidates: BƯỚC 1 LỌC THỢ CHO 1 ĐƠN =====
// CHẠY KHI: mỗi nhịp 2 giây, runRound (dispatch.service.js) gọi cho từng đơn đang chờ thợ
// CSDL: chỉ ĐỌC orders, services, worker_skills, workers, users, order_offers (1 câu SQL)
// 8 điều kiện trong câu SQL (phần WITH o = đơn đang xét: vị trí nhà khách + nhóm dịch vụ):
//   (1) w.verification_status = 'approved'  (2) u.status = 'active'  (3) w.is_online
//   (4) đúng nhóm dịch vụ: JOIN worker_skills ws ON ws.category_id = o.category_id
//   (5) ST_DWithin(..., $2 * 1000): cách nhà khách không quá 10 km (PostGIS, đơn vị mét)
//   (6) w.location_updated_at trong 10 phút gần đây
//   (7) NOT BUSY_SQL: không có đơn accepted / on_the_way / arrived / in_progress (state.js)
//   (8) 2 dòng NOT EXISTS cuối: không đang giữ lời mời khác, chưa từng được mời đơn này
// Trả kèm số liệu cho scoring.js: distance_m · rating_avg, rating_count · jobs_in_category (k)
//   offers_kept, offers_cancelled, offers_missed (c, u, b trong 30 ngày) · jobs_today (h)
// LƯU Ý: không viết chú thích // bên trong câu SQL (giữa 2 dấu `), vì nó sẽ thành một phần câu SQL
export async function findCandidates(db, orderId) {
  const { rows } = await sql( //chạy câu SQL dưới (8 điều kiện đã giải thích ở đầu hàm)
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
    [orderId, RADIUS_KM, LOCATION_MAX_AGE_MINUTES], //$1 = id đơn · $2 = bán kính 10 km · $3 = vị trí phải mới trong 10 phút
  );
  return rows; //danh sách thợ đạt cả 8 điều kiện, kèm số liệu để scoring.js chấm điểm
}
