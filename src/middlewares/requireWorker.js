import { AppError } from '../utils/AppError.js';
import { authenticate, bearerToken } from './requireCustomer.js';

/** API app thợ: header "Authorization: Bearer <token>" của tài khoản role = worker. */
// ===== requireWorker: "người gác cổng" của các API app thợ =====
// DÙNG Ở: routes/worker/index.js, dòng router.use(requireWorker): mọi API nằm dưới dòng đó phải qua đây trước
// LÀM GÌ: lấy token trong header Authorization (bearerToken) -> authenticate (requireCustomer.js): token đúng, chưa hết hạn,
//         tài khoản active, role = 'worker' -> gắn thông tin thợ vào req.user (controller dùng req.user.id). Sai thì 401 / 403, không chạy tiếp
export const requireWorker = async (req, res, next) => {
  try {
    req.user = await authenticate(bearerToken(req), ['worker']); //lấy token trong header -> kiểm tra, chỉ nhận role worker -> gắn thông tin thợ vào req.user
  } catch (err) {
    if (err.status === 403) throw new AppError(403, 'Tài khoản này không phải tài khoản thợ'); //token đúng nhưng không phải tài khoản thợ (VD tài khoản khách) -> 403
    throw err; //lỗi khác (không có token, token sai / hết hạn) -> báo nguyên lỗi đó (401)
  }
  next(); //qua cổng -> chạy tiếp controller
};

/** Dùng chung cho app khách và app thợ (VD tải ảnh lên) */
// DÙNG Ở: routes/upload.routes.js (tải ảnh lên): khách hay thợ đều được
export const requireMobileUser = async (req, res, next) => {
  req.user = await authenticate(bearerToken(req), ['customer', 'worker']); //kiểm tra token, nhận cả khách và thợ
  next(); //qua cổng -> chạy tiếp
};
