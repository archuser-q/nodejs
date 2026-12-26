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
router.post('/auth/login', account.login); //Đăng nhập (LoginScreen) -> login trong account.controller.js -> login trong worker/auth.service.js
router.post('/auth/forgot-password', account.forgotPassword); //Quên mật khẩu bước 1 (ForgotPasswordScreen): gửi mã về email
router.post('/auth/reset-password', account.resetPassword); //Quên mật khẩu bước 2: nhập mã + mật khẩu mới
router.get('/catalog/categories', account.categories); //Danh sách nhóm dịch vụ (màn Nhóm dịch vụ)
router.get('/catalog/services', account.services); //Các dịch vụ cụ thể + giá của mọi nhóm (màn Nhóm dịch vụ)

router.use(requireWorker); //QUAN TRỌNG: Mọi API nằm dưới dòng này trong file này đều yêu cầu phải có token hợp lệ của tài khoản thợ mới dùng được, còn mấy API nằm trên dòng này không cần token của thợ vẫn dùng được

router.get('/auth/me', account.authMe); //Mở app: AuthContext hỏi token này là của thợ nào
router.post('/auth/change-password', account.changePassword); //Đổi mật khẩu (ChangePasswordScreen)

// ── Hồ sơ & xác minh ────────────────────────────────────────────────────────
router.get('/me', account.me); //Yêu cầu GET tới /me thì giao cho hàm me trong account.controller.js (dùng cho lấy hồ sơ thợ, app/frontend gọi qua useWorkerMe)
router.patch('/profile', account.updateProfile); //Yêu cầu PATCH tới /profile (sửa hồ sơ) thì giao cho hàm updateProfile trong account.controller.js
router.put('/skills', account.setSkills); //PUT /api/worker/skills: lưu các nhóm dịch vụ thợ vừa tick (bấm "Lưu" ở màn Nhóm dịch vụ), chuyển cho hàm setSkills trong account.controller.js xử lý
router.post('/documents', account.addDocument); //POST /api/worker/documents: lưu 1 ảnh giấy tờ vào hồ sơ (sau khi ảnh đã tải lên máy chủ), chuyển cho hàm addDocument trong account.controller.js xử lý
router.delete('/documents/:id', account.deleteDocument); //Xoá 1 ảnh giấy tờ (DocumentsScreen) -> deleteDocument trong profile.service.js
router.post('/verification/submit', account.submitVerification); //POST /api/worker/verification/submit: gửi hồ sơ cho admin duyệt (bấm "Gửi hồ sơ xét duyệt"), chuyển cho hàm submitVerification trong account.controller.js xử lý
router.put('/bank-account', account.setBankAccount); //Lưu tài khoản ngân hàng (BankAccountScreen) -> setBank trong profile.service.js

// ── Nhận đơn & vị trí ───────────────────────────────────────────────────────
router.get('/home', account.home); //Dữ liệu Trang chủ (HomeScreen) -> home trong profile.service.js
router.patch('/availability', account.setAvailability); //PATCH /api/worker/availability: bật/tắt nhận đơn (gạt công tắc ở Trang chủ, hoặc app tự tắt khi đăng xuất), chuyển cho hàm setAvailability trong account.controller.js xử lý
router.patch('/location', account.updateLocation); //App tự gửi vị trí (useLocation.ts) / nút Cập nhật vị trí -> updateLocation -> applyLocation trong profile.service.js
router.get('/offers/current', job.currentOffer); //Lấy lời mời đang chờ thợ trả lời (app gọi khi có lời mời mới, trong OfferCenter.tsx) //Lời mời đang chờ (OfferCenter) -> currentOffer trong job.service.js
router.post('/offers/:offerId/accept', job.acceptOffer); //Thợ bấm "Nhận đơn" trên cửa sổ lời mời (OfferCenter.tsx), offerId = id lời mời //Bấm Nhận đơn -> acceptOffer (job.service.js) -> acceptOffer (matching/dispatch.service.js)
router.post('/offers/:offerId/reject', job.rejectOffer); //Bấm Bỏ qua -> rejectOffer (job.service.js) -> rejectOffer (matching/dispatch.service.js)

// ── Đơn của tôi ─────────────────────────────────────────────────────────────
router.get('/orders', job.list); //Danh sách đơn (JobsScreen) -> listJobs trong job.service.js
router.get('/orders/:id', job.detail); //Chi tiết 1 đơn (JobDetailScreen) -> jobDetail
router.post('/orders/:id/status', job.advance); //Thợ vuốt sang bước tiếp ở màn Chi tiết việc (JobDetailScreen.tsx), :id = id đơn //Vuốt sang bước tiếp (JobDetailScreen) -> advanceStatus
router.post('/orders/:id/cancel', job.cancel); //Huỷ đơn / huỷ nhận việc -> cancelJob
router.post('/orders/:id/photos', job.addPhotos); //Thêm ảnh trước / sau khi sửa -> addPhotos
router.delete('/orders/:id/photos/:photoId', job.deletePhoto); //Xoá 1 ảnh của đơn -> deletePhoto
router.post('/orders/:id/extra-quotes', job.createQuote); //Gửi báo giá phát sinh (QuoteSheet) -> createQuote
router.post('/orders/:id/extra-quotes/:quoteId/cancel', job.cancelQuote); //Rút lại báo giá đang chờ -> cancelQuote
router.get('/orders/:id/messages', job.listMessages); //Lấy tin nhắn (ChatScreen) -> listMessages trong customer/interaction.service.js (dùng chung)
router.post('/orders/:id/messages', job.sendMessage); //Gửi tin nhắn -> sendMessage (interaction.service.js)
router.post('/orders/:id/messages/read', job.markMessagesRead); //Đánh dấu tin của khách đã đọc -> markMessagesRead (interaction.service.js)

// ── Thu nhập & ví ───────────────────────────────────────────────────────────
router.get('/earnings/summary', finance.earningsSummary); //Tab Thu nhập: tổng + biểu đồ -> earningsSummary trong finance.service.js
router.get('/earnings', finance.earnings); //Thu nhập từng đơn -> earningsHistory
router.get('/wallet', finance.wallet); //Số dư ví -> wallet
router.get('/wallet/transactions', finance.transactions); //Lịch sử ví (WalletHistoryScreen) -> transactions
router.post('/wallet/withdrawals', finance.withdraw); //Rút tiền (WithdrawScreen) -> createWithdrawal

// ── Đánh giá ────────────────────────────────────────────────────────────────
router.get('/reviews', finance.reviews); //Đánh giá của khách (ReviewsScreen) -> reviews trong finance.service.js

// ── Thông báo ───────────────────────────────────────────────────────────────
router.get('/notifications', account.listNotifications); //Danh sách thông báo (NotificationsScreen) -> listNotifications trong notify.service.js
router.patch('/notifications/read-all', account.markAllNotificationsRead); //Đọc tất cả -> markAllRead
router.patch('/notifications/:id/read', account.markNotificationRead); //Bấm 1 thông báo -> markRead

export default router;
