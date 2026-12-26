/*
TÓM TẮT FILE notify.service.js: THÔNG BÁO + tín hiệu realtime, dùng chung cho app khách và app thợ.
- notify: THÊM 1 dòng notifications rồi gửi 'notification:new' qua Socket.IO. Gọi ở rất nhiều nơi (thợ chuyển bước, báo giá, rút tiền, duyệt hồ sơ...).
- emitOrderUpdated: chỉ gửi tín hiệu 'order:updated' cho khách và thợ của đơn (không lưu CSDL) -> 2 app tự tải lại đơn.
- listNotifications / markRead / markAllRead: phục vụ màn Thông báo (NotificationsScreen.tsx).
*/
import { q as query } from '../../config/db.js';
import { emitToUser } from '../../realtime/socket.js';

/**
 * Lưu 1 thông báo vào bảng notifications rồi gửi ngay qua Socket.IO. Gọi SAU khi transaction đã lưu xong.
 * type: order | offer | quote | chat | payment | review | verification | worker_verification
 */
export const notify = async (userId, { title, body = null, type, data = null }) => {
  const { rows } = await query( //câu SQL dưới: THÊM 1 dòng notifications (is_read mặc định FALSE), lấy lại dòng vừa thêm
    `INSERT INTO notifications (user_id, title, body, type, data)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, title, body, type, data, is_read, created_at`,
    [userId, title, body, type, data],
  );
  emitToUser(userId, 'notification:new', rows[0]); //gửi ngay thông báo đó tới app của người nhận (phòng user:<id>) -> app hiện chấm đỏ / danh sách tự thêm
  return rows[0]; //trả thông báo vừa lưu
};

/** Báo cho các bên liên quan là đơn vừa thay đổi (app tự tải lại) */
export const emitOrderUpdated = (order, extra = {}) => {
  const payload = { order_id: Number(order.id), status: order.status, ...extra }; //nội dung gửi: id đơn + trạng thái hiện tại (+ thông tin thêm nếu có)
  emitToUser(order.customer_id, 'order:updated', payload); //gửi cho khách của đơn
  if (order.worker_id) emitToUser(order.worker_id, 'order:updated', payload); //đơn đã có thợ thì gửi cho thợ
};

//màn Thông báo: ĐỌC notifications của người dùng, mới nhất trước, có chia trang
export const listNotifications = async (userId, { unreadOnly, pageSize, offset }) => {
  const { rows } = await query(
    `SELECT id, title, body, type, data, is_read, created_at, COUNT(*) OVER()::int AS total
     FROM notifications
     WHERE user_id = $1 AND ($2::boolean IS FALSE OR NOT is_read)
     ORDER BY created_at DESC, id DESC
     LIMIT $3 OFFSET $4`,
    [userId, unreadOnly, pageSize, offset], //đọc thông báo của người này (unreadOnly = true thì chỉ lấy chưa đọc), mới nhất trước, 1 trang
  );
  return { items: rows.map(({ total, ...n }) => n), total: rows[0]?.total ?? 0 }; //các thông báo (bỏ cột total) + tổng số
};

//đếm số thông báo chưa đọc
export const unreadCount = async (userId) => {
  const { rows } = await query(
    'SELECT COUNT(*)::int AS unread FROM notifications WHERE user_id = $1 AND NOT is_read',
    [userId], //đếm dòng notifications chưa đọc của người này
  );
  return rows[0]; //trả { unread: số chưa đọc }
};

//bấm 1 thông báo: SỬA notifications.is_read = TRUE (chỉ dòng của chính người đó)
export const markRead = async (userId, id) => {
  const { rows } = await query(
    `UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2
     RETURNING id, title, body, type, data, is_read, created_at`,
    [id, userId], //SỬA is_read = TRUE cho đúng thông báo đó của đúng người đó, lấy lại dòng
  );
  return rows[0] ?? null; //không có dòng nào (sai id / của người khác) -> null, controller báo 404
};

//"Đọc tất cả": SỬA is_read = TRUE mọi dòng chưa đọc, trả số dòng đã đổi
export const markAllRead = async (userId) => {
  const { rowCount } = await query(
    'UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND NOT is_read',
    [userId], //SỬA is_read = TRUE mọi thông báo chưa đọc của người này
  );
  return { updated: rowCount }; //trả số dòng vừa đổi
};
