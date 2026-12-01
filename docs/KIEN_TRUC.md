# Kiến trúc THỢ NHANH — đọc code từ đâu

Tài liệu này giúp cả nhóm đọc lại code để bảo vệ và vấn đáp: thư mục nào làm gì, một yêu cầu đi qua những file nào, tính năng X nằm ở đâu. Chi tiết API: `CUSTOMER_API.md`, `WORKER_API.md`, `ADMIN_API.md`. Chi tiết thuật toán ghép cặp: `MATCHING.md`.

## 1. Toàn cảnh

```
 App khách (Expo)        App thợ (Expo)         Web quản trị (React + Vite)
 thonhanh-customer-app   thonhanh-worker-app    dashboard
        │ Bearer JWT            │ Bearer JWT            │ cookie httpOnly
        ▼                       ▼                       ▼
 /api/customer/...       /api/worker/...        /api/admin/...      ← 1 backend Node.js (repo này)
        └──────── Socket.IO (cùng cổng 3000, phòng "user:<id>") ─────┘
                                 │
                     PostgreSQL 16 + PostGIS (1 CSDL dùng chung)
```

- **3 app, 1 backend, 1 CSDL.** Hai app di động gọi API bằng `Authorization: Bearer <JWT>`; web quản trị đăng nhập bằng cookie và gọi qua proxy cùng origin (`/api`).
- **Realtime**: server đẩy sự kiện vào phòng riêng của từng người (`user:<id>`), app nghe để tải lại đúng phần dữ liệu liên quan (bảng ở mục 5).
- **Vòng ghép cặp** chạy nền ngay trong tiến trình API (`services/matching/dispatcher.js`), mỗi 2 giây chia các đơn đang tìm thợ.

## 2. Cấu trúc thư mục backend

```
src/
  server.js                 khởi động HTTP + Socket.IO + vòng ghép cặp chạy nền
  app.js                    Express: CORS, gắn router /api/admin, /api/customer, /api/worker, /api/uploads, /media
  config/
    env.js                  biến môi trường bắt buộc (DB, JWT...)
    db.js                   pool PostgreSQL; sql()/q() trả số thay vì chuỗi cho BIGINT/NUMERIC
    settings.js             tham số nghiệp vụ có mặc định: hoa hồng, rút tiền tối thiểu, nhịp ghép, đăng nhập Google/Facebook (app khách), SMTP
  middlewares/              requireAdmin (cookie) · requireCustomer / requireWorker (Bearer JWT) · ErrorHandler
  realtime/socket.js        Socket.IO: xác thực token, phòng user:<id>, emitToUser()
  routes/                   chỉ khai báo đường dẫn → controller
    admin/  customer/  worker/  upload.routes.js
  controllers/              đọc & kiểm tra dữ liệu vào (req) → gọi service → trả JSON
    admin/  customer/  worker/
  services/                 nghiệp vụ + SQL
    admin/                  web quản trị: thợ, khách, đơn, danh mục, khiếu nại, tài chính, bản đồ giám sát, báo cáo
    customer/               app khách: tài khoản, đặt / huỷ đơn, chat, thanh toán, đánh giá, khiếu nại, bảo hành
    worker/                 app thợ: tài khoản, hồ sơ & giấy tờ, nhận / làm đơn, thu nhập, ví, rút tiền
    matching/               ghép cặp: lọc ứng viên (candidate.js), 1 nhịp ghép + nhận / bỏ qua lời mời (dispatch.service.js),
                            vòng chạy nền (dispatcher.js)
    shared/                 dùng chung 3 phía: thông báo (notify.service.js), email (mail), thông báo đẩy Expo (push)
  algorithms/               THUẬT TOÁN THUẦN — không đụng CSDL, kiểm thử độc lập (test/algorithms.test.js)
    scoring.js              hàm điểm Weighted Scoring 5 tiêu chí + xếp hạng
  utils/                    AppError, JWT, cookie, transaction (tx.js), kiểm tra dữ liệu vào (validate.js), giờ VN & tiền (vn.js)
migrations/                 1 file schema (gộp ngày 17/11, đọc là thấy cả CSDL); đổi CSDL thì thêm file migration mới
scripts/                    docker-start (khởi động trong Docker) · seed-demo (dữ liệu demo) · worker-bots (thợ ảo) · demo-customer (khách giả lập) ·
                            reset-db · create-admin
test/                       kiểm thử tích hợp trên PostgreSQL thật (mục 7)
docs/                       tài liệu (file này, API, ghép cặp)
```

**Quy tắc chia tầng** (giống nhau cho cả 3 phía): `routes` chỉ khai báo đường dẫn → `controllers` kiểm tra dữ liệu vào, không có SQL → `services` làm nghiệp vụ và SQL → `algorithms` chỉ có tính toán thuần. Lỗi nghiệp vụ ném `AppError(status, 'câu tiếng Việt')`, `ErrorHandler` trả `{ message }` cho app hiển thị thẳng.

## 3. Một yêu cầu đi qua những file nào (ví dụ "khách đặt đơn")

| Bước | File | Việc |
|---|---|---|
| 1 | `routes/customer/index.js` | `POST /orders` → `requireCustomer` → `order.create` |
| 2 | `controllers/customer/order.controller.js` → `create` | kiểm tra dịch vụ, địa chỉ, ảnh, có SĐT |
| 3 | `services/customer/order.service.js` → `createOrder` | chặn nếu còn đơn chưa thanh toán, lưu đơn trạng thái `matching` (transaction) — từ đây đơn nằm trong "hàng đợi" |
| 4 | `services/matching/dispatch.service.js` → `runRound` (nhịp 2 giây kế tiếp) | lọc ứng viên (`matching/candidate.js`, PostGIS) → chấm điểm (`algorithms/scoring.js`) → mời thợ điểm cao nhất còn rảnh (đơn đặt trước xét trước) → ghi `order_offers` |
| 5 | `realtime/socket.js` + `shared/notify.service.js` | đẩy `offer:new` + thông báo cho thợ được mời |
| 6 | App thợ `src/screens/home/OfferCenter.tsx` | hiện lời mời toàn màn hình, đếm ngược; thợ bấm Nhận → `POST /api/worker/offers/:id/accept` |

## 4. Các luồng nghiệp vụ chính và file tương ứng

| Luồng | Backend | App / web |
|---|---|---|
| Đăng ký, đăng nhập, quên mật khẩu | thợ: `services/worker/auth.service.js` (email + mật khẩu; quên mật khẩu dùng chung hàm của khách); khách: `services/customer/auth.service.js` (+ Google / Facebook, quên mật khẩu, `customer/social.js`); admin: `services/admin/auth.service.js` | app thợ `screens/auth/`, app khách, web `routes/login.tsx` |
| Thợ hoàn thiện hồ sơ: thông tin, nhóm dịch vụ, 3 ảnh + chứng chỉ | `services/worker/profile.service.js` (`me`, `addDocument`, `deleteDocument`, `review_state`, `blockers`) | app thợ `screens/onboarding/OnboardingScreen.tsx`, `screens/account/PersonalInfoScreen.tsx`, `SkillsScreen.tsx`, `DocumentsScreen.tsx` |
| Admin duyệt từng giấy / cả hồ sơ, bỏ duyệt; duyệt ảnh thợ gửi lại | `services/admin/worker.service.js` (`reviewDocument`, `reviewWorker`, `dropReplacedDocs`), `controllers/admin/worker.controller.js` | web `components/workers/DocumentReview.tsx`, `WorkerDetailDrawer.tsx` |
| Bật nhận đơn, gửi vị trí | `services/worker/profile.service.js` (`setAvailability`, `updateLocation`) | app thợ `screens/home/HomeScreen.tsx`, `hooks/useLocation.ts` |
| Ghép cặp: lời mời, hết giờ, mời thợ khác, huỷ đơn quá hạn | `services/matching/*`, `algorithms/*` | app thợ `screens/home/OfferCenter.tsx`; web chi tiết đơn (bảng lời mời) |
| Làm đơn: đi → đến → (báo giá phát sinh, chờ khách) → tick an toàn điện → sửa → ảnh sau → hoàn thành | `services/worker/job.service.js` (`advanceStatus`, ảnh, báo giá phát sinh) | app thợ `screens/jobs/JobDetailScreen.tsx`, `QuoteSheet.tsx`, `components/Safety.tsx`; app khách `TrackScreen.tsx` |
| Thanh toán (chỉ MoMo / VNPay sandbox) → ví thợ | `services/customer/interaction.service.js` (`createPayment`, `settlePayment`) → `services/worker/finance.service.js` (`recordPaidOrder`) | app khách `TrackScreen.tsx`; app thợ thông báo nổi + `screens/earnings/` |
| Thu nhập (hôm nay / tuần / tháng, biểu đồ) | `services/worker/finance.service.js` (`earningsSummary`, `earningsHistory`), giờ VN ở `services/worker/time.js` | app thợ `screens/earnings/EarningsScreen.tsx`, `components/Charts.tsx` |
| Rút tiền (thành công ngay, giả lập chuyển khoản) | `services/worker/finance.service.js` (`createWithdrawal`), `routes/admin/withdrawal.routes.js` (lịch sử) | app thợ `WalletScreens.tsx`; web `components/finance/WithdrawalsPanel.tsx` |
| Đánh giá → `rating_avg`, `rating_count` (vào tiêu chí Tin cậy của ghép cặp) | `services/customer/interaction.service.js` (`createReview`); thợ xem: `services/worker/finance.service.js` (`reviews`) | app khách `ReviewScreen.tsx`; app thợ `screens/account/ReviewsScreen.tsx` |
| Khiếu nại, bảo hành của khách | `services/customer/interaction.service.js`; `services/admin/complaint.service.js` | web `routes/_admin/complaints.tsx` |
| Bản đồ giám sát, tổng quan, thống kê | `services/admin/monitor.service.js`, `dashboard.service.js`, `report.service.js` | web `routes/_admin/monitor.tsx`, `index.tsx`, `reports.tsx` |

## 5. Sự kiện realtime (Socket.IO)

| Sự kiện | Phát ở | App nghe |
|---|---|---|
| `offer:new` / `offer:closed` | `services/matching/dispatch.service.js`, huỷ đơn (`customer/order.service.js`, `admin/order.service.js`) | app thợ (`realtime/useRealtime.ts` → `OfferCenter`) |
| `order:updated` | `shared/notify.service.js` → `emitOrderUpdated` (mọi chỗ đổi trạng thái đơn, báo giá, thanh toán) | cả 2 app |
| `worker:location` | `services/worker/profile.service.js` (thợ đang tới) | app khách (`TrackScreen`) |
| `message:new` | `services/customer/interaction.service.js` (chat dùng chung) | cả 2 app |
| `notification:new` | `shared/notify.service.js` → `notify()` | cả 2 app (app thợ hiện thông báo nổi khi khách trả tiền, khi lệnh rút được duyệt; tải lại hồ sơ khi có kết quả duyệt) |

## 6. Ba thuật toán chính (để vấn đáp)

1. **Điểm phù hợp** (`algorithms/scoring.js`): mỗi cặp thợ – đơn có điểm S ∈ [0, 1] = 5 tiêu chí × trọng số (Khoảng cách 0,35 · Tin cậy 0,30 · Kinh nghiệm 0,15 · Nhận đơn 0,10 · Đơn hôm nay 0,10). Kinh nghiệm = số đơn đã hoàn thành cùng nhóm dịch vụ (`matching/candidate.js` đếm), không dùng số năm tự khai.
2. **Điểm tin cậy** (`algorithms/scoring.js`, số liệu đếm trong `matching/candidate.js`): `0,6 × sao làm mượt / 5 + 0,4 × làm trọn`, sao làm mượt `(5 × 4 + tổng sao) / (5 + số lượt)`, làm trọn `(giữ + 3) / (giữ + tự huỷ + 3)` trong 30 ngày. Chỉ dùng trong backend, app không hiển thị.
3. **Chọn thợ** (`runRound` trong `services/matching/dispatch.service.js`): mỗi nhịp 2 giây xét các đơn đang chờ theo thứ tự đặt; mỗi đơn mời thợ điểm cao nhất chưa được mời trong nhịp đó. Chi tiết: `MATCHING.md`.

## 7. Kiểm thử (`npm test`)

| File | Phạm vi |
|---|---|
| `test/algorithms.test.js` | hàm điểm, tiêu chí Nhận đơn, tiêu chí Tin cậy, số sao làm mượt (không cần CSDL) |
| `test/worker-flow.test.js` | app thợ: tài khoản, quên mật khẩu, hồ sơ & duyệt, gửi lại ảnh khi đã duyệt, luồng đơn đầy đủ (có an toàn điện), thanh toán → ví, rút tiền, ghép cặp (mời lần lượt, đơn đặt trước xét trước, huỷ quá hạn), báo giá trước khi sửa, realtime |
| `test/customer-app.test.js` | app khách: tài khoản, đặt đơn khớp vòng ghép và app thợ |
| `test/admin-dashboard.test.js` | web quản trị: duyệt từng giấy tờ, khiếu nại, bản đồ, thông báo, chi tiết đơn, tài chính |

Chạy 1 file: `node --test test/algorithms.test.js` (không cần CSDL).
