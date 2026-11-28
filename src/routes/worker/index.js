import { Router } from 'express';
import * as account from '../../controllers/worker/account.controller.js';
import * as job from '../../controllers/worker/job.controller.js';
import * as finance from '../../controllers/worker/finance.controller.js';
import { requireWorker } from '../../middlewares/requireWorker.js';

/**
 * API App Thợ — /api/worker/...  [B]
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

router.use(requireWorker);

router.get('/auth/me', account.authMe);
router.post('/auth/change-password', account.changePassword);

// ── Hồ sơ & xác minh ────────────────────────────────────────────────────────
router.get('/me', account.me);
router.patch('/profile', account.updateProfile);
router.put('/skills', account.setSkills);
router.post('/documents', account.addDocument);
router.delete('/documents/:id', account.deleteDocument);
router.post('/verification/submit', account.submitVerification);
router.put('/bank-account', account.setBankAccount);

// ── Nhận đơn & vị trí ───────────────────────────────────────────────────────
router.get('/home', account.home);
router.patch('/availability', account.setAvailability);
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
router.get('/wallet/withdrawals', finance.withdrawals);

// ── Đánh giá ────────────────────────────────────────────────────────────────
router.get('/reviews', finance.reviews);

// ── Thông báo ───────────────────────────────────────────────────────────────
router.get('/notifications', account.listNotifications);
router.patch('/notifications/read-all', account.markAllNotificationsRead);
router.patch('/notifications/:id/read', account.markNotificationRead);

export default router;
