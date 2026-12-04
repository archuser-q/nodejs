import { Router } from 'express';
import * as account from '../../controllers/worker/account.controller.js';
import * as job from '../../controllers/worker/job.controller.js';
import * as finance from '../../controllers/worker/finance.controller.js';
import { requireWorker } from '../../middlewares/requireWorker.js';

/**
 * API App Thợ: /api/worker/...
 * Đăng nhập trả về token, các API còn lại gửi header "Authorization: Bearer <token>" (role = worker).
 * Quy ước giống app khách: trả JSON trực tiếp, lỗi { message }, danh sách { items, total, page, pageSize }.
 */
const router = Router();

// ── Không cần đăng nhập vẫn truy cập được ─────────────────────────────────────────────────────
router.post('/auth/register', account.register); //ai gửi POST tới /auth/register thì giao cho hàm register trong account.controller.js. Hàm đó kiểm tra xong lại giao cho hàm register trong auth.service.js
router.post('/auth/login', account.login);
router.post('/auth/forgot-password', account.forgotPassword);
router.post('/auth/reset-password', account.resetPassword);
router.get('/catalog/categories', account.categories);
router.get('/catalog/services', account.services);

router.use(requireWorker); //QUAN TRỌNG: Mọi API nằm dưới dòng này trong file này đều yêu cầu phải có token hợp lệ của tài khoản thợ mới dùng được, còn mấy API nằm trên dòng này không cần token của thợ vẫn dùng được

router.get('/auth/me', account.authMe);
router.post('/auth/change-password', account.changePassword);

// ── Hồ sơ & xác minh ────────────────────────────────────────────────────────
router.get('/me', account.me); //Yêu cầu GET tới /me thì giao cho hàm me trong account.controller.js (dùng cho lấy hồ sơ thợ, app/frontend gọi qua useWorkerMe)
router.patch('/profile', account.updateProfile); //Yêu cầu PATCH tới /profile (sửa hồ sơ) thì giao cho hàm updateProfile trong account.controller.js
router.put('/skills', account.setSkills); //PUT /api/worker/skills: lưu các nhóm dịch vụ thợ vừa tick (bấm "Lưu" ở màn Nhóm dịch vụ), chuyển cho hàm setSkills trong account.controller.js xử lý
router.post('/documents', account.addDocument); //POST /api/worker/documents: lưu 1 ảnh giấy tờ vào hồ sơ (sau khi ảnh đã tải lên máy chủ), chuyển cho hàm addDocument trong account.controller.js xử lý
router.delete('/documents/:id', account.deleteDocument);
router.post('/verification/submit', account.submitVerification); //POST /api/worker/verification/submit: gửi hồ sơ cho admin duyệt (bấm "Gửi hồ sơ xét duyệt"), chuyển cho hàm submitVerification trong account.controller.js xử lý
router.put('/bank-account', account.setBankAccount);

// ── Nhận đơn & vị trí ───────────────────────────────────────────────────────
router.get('/home', account.home);
router.patch('/availability', account.setAvailability); //PATCH /api/worker/availability: bật/tắt nhận đơn (gạt công tắc ở Trang chủ, hoặc app tự tắt khi đăng xuất), chuyển cho hàm setAvailability trong account.controller.js xử lý
router.patch('/location', account.updateLocation);
router.get('/offers/current', job.currentOffer);
router.post('/offers/:offerId/accept', job.acceptOffer);
router.post('/offers/:offerId/reject', job.rejectOffer);

// ── Đơn của tôi ─────────────────────────────────────────────────────────────
router.get('/orders', job.list);
router.get('/orders/:id', job.detail);
router.post('/orders/:id/status', job.advance);
router.post('/orders/:id/cancel', job.cancel);
router.post('/orders/:id/photos', job.addPhotos);
router.delete('/orders/:id/photos/:photoId', job.deletePhoto);
router.post('/orders/:id/extra-quotes', job.createQuote);
router.post('/orders/:id/extra-quotes/:quoteId/cancel', job.cancelQuote);
router.get('/orders/:id/messages', job.listMessages);
router.post('/orders/:id/messages', job.sendMessage);
router.post('/orders/:id/messages/read', job.markMessagesRead);

// ── Thu nhập & ví ───────────────────────────────────────────────────────────
router.get('/earnings/summary', finance.earningsSummary);
router.get('/earnings', finance.earnings);
router.get('/wallet', finance.wallet);
router.get('/wallet/transactions', finance.transactions);
router.post('/wallet/withdrawals', finance.withdraw);

// ── Đánh giá ────────────────────────────────────────────────────────────────
router.get('/reviews', finance.reviews);

// ── Thông báo ───────────────────────────────────────────────────────────────
router.get('/notifications', account.listNotifications);
router.patch('/notifications/read-all', account.markAllNotificationsRead);
router.patch('/notifications/:id/read', account.markNotificationRead);

export default router;
