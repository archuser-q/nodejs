/**
 * Kênh realtime (Socket.IO) cho app khách / app thợ.
 *
 * Client kết nối kèm token:  io(URL, { auth: { token } })
 * Mỗi user vào phòng riêng "user:<id>", server đẩy sự kiện tới đúng người:
 *   order:updated     { order_id, status }            – đơn đổi trạng thái / có báo giá / thanh toán
 *   worker:location   { order_id, lat, lng, updated_at } – vị trí thợ đang tới
 *   message:new       Message                           – tin nhắn mới trong đơn
 *   notification:new  Notification                      – thông báo mới
 */
import { Server } from 'socket.io';
import { authenticate } from '../middlewares/requireCustomer.js';

let io = null; //máy chủ Socket.IO (initSocket gán vào, emitToUser dùng)

// ===== HÀM initSocket: mở máy chủ Socket.IO =====
// CHẠY KHI: server.js khởi động backend (gọi 1 lần)
// LÀM GÌ: mỗi app kết nối tới phải gửi token -> authenticate (requireCustomer.js) kiểm tra token, chỉ nhận role customer / worker
//         -> hợp lệ thì cho vào phòng riêng "user:<id>" (VD thợ Sáng id 12 vào phòng user:12)
export const initSocket = (httpServer) => {
  io = new Server(httpServer, { cors: { origin: true, credentials: true } }); //mở Socket.IO chạy chung cổng 3000 với API, cho mọi địa chỉ kết nối

  io.use(async (socket, next) => { //chạy mỗi khi 1 app kết nối tới, trước khi cho vào:
    try {
      socket.user = await authenticate(socket.handshake.auth?.token, ['customer', 'worker']); //kiểm tra token app gửi kèm (auth.token), hợp lệ thì gắn thông tin người dùng vào socket.user
      next(); //cho kết nối
    } catch (err) {
      next(new Error(err.message)); //token sai / hết hạn -> từ chối kết nối
    }
  });

  io.on('connection', (socket) => { //kết nối thành công:
    socket.join(`user:${socket.user.id}`); //cho vào phòng riêng của người đó, VD user:12
  });

  return io; //trả máy chủ Socket.IO cho server.js
};

// ===== HÀM emitToUser: gửi 1 sự kiện tới đúng 1 người =====
// DÙNG Ở: notify, emitOrderUpdated (notify.service.js), sendOffer / closeOrderOffers (dispatch.service.js), sendMessage, updateLocation...
// VD emitToUser(12, 'offer:new', {...}) -> app thợ Sáng (useRealtime.ts) nhận được ngay, rồi tự gọi lại API lấy lời mời.
// Không lưu gì vào CSDL; app đang tắt thì lỡ sự kiện, nên app vẫn hỏi định kỳ để không sót
export const emitToUser = (userId, event, payload) => {
  if (io && userId) io.to(`user:${userId}`).emit(event, payload); //Socket.IO đã mở và có id người nhận -> gửi sự kiện vào phòng user:<id> (mọi máy người đó đang mở app đều nhận)
};
