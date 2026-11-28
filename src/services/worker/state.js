/**
 * Trạng thái làm việc của thợ và phí nền tảng (dùng chung cho bộ điều phối và API app thợ).  [B]
 *
 * App thợ hiển thị 3 trạng thái: offline (tắt nhận đơn) · busy (đang có đơn chưa xong) · online (đang chờ đơn).
 * "Bận" không lưu thành cột: luôn tính từ bảng orders nên không bao giờ lệch.
 */
import { settings } from '../../config/settings.js';

/** Đơn thợ đang giữ (đã nhận, chưa xong). Mỗi thợ tối đa 1 đơn như vậy */
export const OPEN_JOB_STATUSES = ['accepted', 'on_the_way', 'arrived', 'in_progress'];
/** Đã lên đường tới nhà khách trở đi */
export const INFLIGHT_STATUSES = ['on_the_way', 'arrived', 'in_progress'];

/** Câu SQL con: thợ w (bảng workers đặt bí danh w) đang có đơn chưa xong */
export const BUSY_SQL = `EXISTS (SELECT 1 FROM orders x WHERE x.worker_id = w.user_id
  AND x.status IN (${OPEN_JOB_STATUSES.map((s) => `'${s}'`).join(', ')}))`;

export const availabilityOf = (w) => (!w.is_online ? 'offline' : w.is_busy ? 'busy' : 'online');

/** Phí nền tảng của 1 đơn (15 % tổng tiền khách trả) */
export const commissionOf = (gross) => Math.round(Number(gross) * settings.commissionRate);
