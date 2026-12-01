# Sổ tay bảo vệ — phần thành viên B (App thợ + Ghép cặp)

Cách dùng: mỗi chức năng đi theo **Màn hình → API → File backend → Bảng CSDL**. Cuối sổ có câu hỏi thường gặp và
kịch bản demo. Số liệu trong sổ khớp với code ngày 26/11/2026 (`npm test`: 35/35 bài đạt).

## 1. Kiến trúc 1 phút

```
App khách (Expo) ─┐                         ┌─ PostgreSQL 16 + PostGIS (1 CSDL chung)
App thợ (Expo)  ──┼── HTTP + Socket.IO ──> Backend Node 22 / Express 5 ──┤
Web quản trị    ──┘    cổng 3000            │                            └─ vòng ghép cặp chạy nền (mỗi 2 giây)
```

- Backend chia tầng: `routes` (đường dẫn) → `controllers` (kiểm tra dữ liệu vào) → `services` (nghiệp vụ + SQL) →
  `algorithms` (tính toán thuần, không đụng CSDL, kiểm thử riêng được).
- Đăng nhập: app dùng JWT (`Authorization: Bearer`), web quản trị dùng cookie.
- Realtime: Socket.IO, mỗi người dùng 1 phòng `user:<id>`; server đẩy `offer:new`, `offer:closed`, `order:updated`,
  `message:new`, `notification:new`, `worker:location`.

## 2. Bảng chức năng app thợ

App thợ có 4 tab: **Trang chủ · Công việc · Thu nhập · Hồ sơ**. Màn hình nằm ở `thonhanh-worker-app/src/screens/`,
backend ở `backend-node/src/`.

| Chức năng | Màn hình | API `/api/worker` | Backend | Bảng |
|---|---|---|---|---|
| Đăng ký, đăng nhập, quên / đổi mật khẩu | `auth/LoginScreen`, `RegisterScreen`, `ForgotPasswordScreen`, `account/ChangePasswordScreen` | `/auth/register`, `/auth/login`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password` | `services/worker/auth.service.js` | `users`, `workers`, `password_reset_codes` |
| Hoàn thiện hồ sơ (ngay sau khi tạo tài khoản) | `onboarding/OnboardingScreen` | `GET /me` (`onboarding`: còn thiếu gì, gửi được chưa) | `services/worker/profile.service.js` | |
| Thông tin cá nhân | `account/PersonalInfoScreen` | `PATCH /profile` | `profile.service.js` | `users`, `workers` |
| Nhóm dịch vụ (kèm danh sách việc, giá) | `account/SkillsScreen` | `GET /catalog/categories`, `/catalog/services`, `PUT /skills` | `profile.service.js` | `worker_skills`, `services` |
| Giấy tờ: 3 ảnh + chứng chỉ | `account/DocumentsScreen` | `POST /documents`, `DELETE /documents/:id`, `/verification/submit` | `profile.service.js` | `worker_documents` |
| Bật / tắt nhận đơn | `home/HomeScreen` | `PATCH /availability`, `GET /home` | `profile.service.js` | `workers.is_online` |
| Gửi vị trí 15 giây / lần | `hooks/useLocation.ts`, `account/LocationScreen` | `PATCH /location` | `profile.service.js` | `workers.current_location` |
| Lời mời: Nhận / Bỏ qua | `home/OfferCenter` | `/offers/current`, `/offers/:id/accept`, `/reject` | `services/matching/dispatch.service.js` | `order_offers` |
| Danh sách đơn (Đang làm / Hoàn thành / Đã huỷ) | `jobs/JobsScreen` | `GET /orders?group=` | `services/worker/job.service.js` | `orders` |
| Làm đơn (đi, đến, sửa, xong) | `jobs/JobDetailScreen` | `POST /orders/:id/status` | `job.service.js` | `orders`, `order_status_history` |
| Kiểm tra an toàn điện (4 mục) | `components/Safety.tsx` trong `JobDetailScreen` | `POST /orders/:id/status` `{ status: 'in_progress', safety_confirmed: true }` | `job.service.js` | `orders.safety_checked_at` |
| Báo giá phát sinh | `jobs/QuoteSheet` | `POST /orders/:id/extra-quotes`, `.../cancel` | `job.service.js` | `order_extra_quotes`, `orders.extra_amount` |
| Ảnh trước / sau | `jobs/JobDetailScreen` | `/orders/:id/photos` | `job.service.js` | `order_photos` |
| Huỷ đơn | `jobs/JobDetailScreen` | `POST /orders/:id/cancel` | `job.service.js` → `requeueAfterWorkerCancel` | `orders`, `order_offers` |
| Chat, gọi khách | `jobs/ChatScreen` | `/orders/:id/messages` | `services/customer/interaction.service.js` (dùng chung) | `messages` |
| Thu nhập (biểu đồ ngày / tuần / tháng) | `earnings/EarningsScreen` | `/earnings/summary`, `/earnings` | `services/worker/finance.service.js` | `payments`, `orders` |
| Ví, rút tiền, ngân hàng | `earnings/WalletScreens` | `/wallet`, `/wallet/transactions?kind=`, `POST /wallet/withdrawals`, `PUT /bank-account` | `finance.service.js` | `worker_transactions`, `worker_withdrawals`, `workers` (cột ngân hàng) |
| Đánh giá của khách | `account/ReviewsScreen` | `GET /reviews` | `finance.service.js` | `reviews` |
| Thông báo | `common/NotificationsScreen` | `/notifications` | `services/shared/notify.service.js` | `notifications` |

Phần chung của app: `api/` (gọi API + kiểu dữ liệu), `auth/AuthContext.tsx` (đăng nhập, lưu token),
`realtime/useRealtime.ts` (Socket.IO), `navigation/` (4 tab + các màn con), `components/` (nút, ô nhập, thẻ, nút vuốt,
bản đồ, biểu đồ…).

## 3. Các luồng cần thuộc

### 3.1. Từ lúc khách đặt đến lúc thợ nhận

1. App khách `POST /api/customer/orders` → lưu đơn `status = 'matching'`, giá công cơ bản chép từ
   `services.base_price` vào `orders.estimated_price`. Đơn `matching` chưa có lời mời đang chờ chính là "hàng đợi".
2. Nhịp 2 giây (`dispatcher.js` → `runRound`): lấy mọi đơn đang chờ → **Lọc** (`candidate.js`, PostGIS `ST_DWithin`)
   → **Chấm điểm** (`algorithms/scoring.js`) → **Chọn thợ**: đơn đặt trước xét trước, mời thợ điểm cao nhất còn rảnh.
3. Mỗi đơn chọn được thợ: ghi 1 dòng `order_offers` (`offered`, hết hạn sau 60 giây) → Socket.IO `offer:new` tới app thợ.
4. App thợ hiện màn lời mời (rung, đếm ngược). Thợ bấm **Nhận** → `acceptOffer`: khoá dòng đơn (`FOR UPDATE`),
   kiểm tra còn hạn, đơn chưa có thợ → `orders.status = 'accepted'`, báo khách.
5. Thợ **Bỏ qua** hoặc hết 60 giây → lời mời `rejected` / `expired` → nhịp sau mời thợ khác (không mời lại thợ cũ).
6. Quá 15 phút chưa ai nhận → hệ thống huỷ đơn, báo khách.

### 3.2. Làm đơn: đến nơi → báo giá → an toàn điện → sửa

```
accepted ─vuốt─> on_the_way ─vuốt─> arrived ──────────────────────────────> in_progress ─vuốt─> completed
                                       │  (báo giá phát sinh, chờ khách)      ▲   cần ≥ 1 ảnh sau khi sửa
                                       └── tick đủ 4 mục an toàn điện ────────┘
```

- **Báo giá phát sinh** chỉ khi đơn ở `arrived`. Máy chủ trả `can_quote = arrived && không có báo giá chờ && chưa có
  báo giá được đồng ý`. Gửi báo giá → `order_extra_quotes (pending)`; còn `pending` thì chưa bắt đầu sửa được, thợ rút lại được.
- Khách đồng ý → `approved`, cộng vào `orders.extra_amount`. Từ chối → thợ báo giá lại, làm theo giá cơ bản, hoặc huỷ.
  Đã bắt đầu sửa thì không báo giá được nữa. Mỗi đơn tối đa 1 báo giá được đồng ý.
- **An toàn điện**: ngắt cầu dao, thử lại chắc chắn hết điện, đồ bảo hộ, báo khách. Chưa tick đủ thì nút vuốt "Bắt đầu sửa"
  bị khoá; máy chủ cũng chặn nếu thiếu `safety_confirmed` và lưu thời điểm vào `orders.safety_checked_at`.

### 3.3. Tiền

- Khách trả = `estimated_price + extra_amount`, qua MoMo / VNPay (sandbox) → `settlePayment()` → `recordPaidOrder()`:
  phí nền tảng 15 % ghi `orders.commission_amount`, ví thợ cộng **85 %** (1 dòng `earning` trong `worker_transactions`,
  `balance_after` = số dư sau giao dịch).
- Mỗi đơn chỉ ghi ví 1 lần: chỉ mục duy nhất `(order_id, type)`. Ví không âm: `CHECK (wallet_balance >= 0)`.
- Rút tiền: kiểm tra ngân hàng, tối thiểu 50.000đ, không vượt số dư -> trừ ví (`withdraw`) và thành công ngay. Chuyển khoản là giả lập (mã `SANDBOX-WD-...`), giống thanh toán MoMo/VNPay giả lập phía khách; làm thật thì nối dịch vụ chi hộ của ngân hàng.

### 3.4. Hồ sơ và duyệt hồ sơ

1. Tạo tài khoản → app mở màn **Hoàn thiện hồ sơ** gồm 3 bước: thông tin (SĐT, số năm kinh nghiệm tự khai), nhóm dịch vụ,
   giấy tờ (CCCD 2 mặt + chân dung, chứng chỉ không bắt buộc). Thợ bỏ qua được để xem app trước, nhưng chưa bật nhận đơn được.
2. Đủ 3 bước → **Gửi hồ sơ** → `submitted_at`, `review_state = 'pending'`.
3. Admin duyệt từng ảnh trên web → `approved`, hoặc từ chối kèm lý do → thợ chụp lại ảnh đó rồi gửi lại.
4. **Đã duyệt mà cần đổi ảnh** (VD làm lại CCCD): thợ "Gửi ảnh mới để cập nhật" → ảnh mới chờ duyệt, ảnh cũ vẫn dùng,
   thợ vẫn nhận đơn. Admin duyệt ảnh mới thì ảnh cũ tự xoá; từ chối thì giữ ảnh cũ. Ảnh đã duyệt không gỡ được, chỉ thay.
5. Chứng chỉ thêm / gỡ bất cứ lúc nào, tối đa 5.

## 4. Thuật toán ghép cặp (nói trong 2 phút)

**Điểm phù hợp** S ∈ [0, 1] của 1 cặp thợ – đơn:

```
S = 0,35·Khoảng cách + 0,30·Tin cậy + 0,15·Kinh nghiệm + 0,10·Nhận đơn + 0,10·Đơn hôm nay

Khoảng cách = 1 − d / 10 km               Đơn hôm nay = 1 − min(số đơn hôm nay, 5) / 5
Kinh nghiệm = min(số đơn đã hoàn thành cùng nhóm dịch vụ, 20) / 20      (không dùng số năm thợ tự khai)
Tin cậy     = 0,6 × sao làm mượt / 5 + 0,4 × làm trọn
    sao làm mượt = (5×4 + tổng sao) / (5 + số lượt)       làm trọn = (giữ + 3) / (giữ + tự huỷ + 3)
Nhận đơn    = (nhận + 3) / (nhận + bỏ lỡ + 3)              nhận = giữ + tự huỷ; các số lời mời tính trong 30 ngày
```

Ví dụ: cách 2 km, 4,8★ / 25 lượt, đã làm xong 10 đơn cùng nhóm; 30 ngày qua nhận 5 lời mời (4 làm trọn, 1 tự huỷ),
bỏ lỡ 2; hôm nay 1 đơn.
Tin cậy = 0,6 × 0,933 + 0,4 × 0,875 = 0,91 → `S = 0,28 + 0,273 + 0,075 + 0,08 + 0,08 = 0,788`.

Thông số cố định trong code (`algorithms/scoring.js`, `dispatch.service.js`), admin không chỉnh — đổi thì sửa code.

**Chọn thợ**: xét các đơn đang chờ theo thứ tự đặt (đặt trước xét trước). Mỗi đơn mời thợ có điểm cao nhất chưa được mời
trong nhịp đó; mỗi thợ chỉ giữ 1 lời mời. Đơn chưa có thợ thì xét lại ở nhịp sau.

**Vì sao đơn đặt trước xét trước**: công bằng với khách (ai đặt trước được phục vụ trước), dễ giải thích, dễ kiểm tra.
Hai đơn cùng tranh một thợ trong cùng 2 giây là ít gặp ở quy mô đồ án. Hướng phát triển: khi đơn nhiều, gom các đơn trong
một nhịp và chia bằng thuật toán Hungarian (bài toán phân công) để tổng điểm của cả nhóm đơn cao nhất.

## 5. CSDL phần B

```mermaid
erDiagram
    users ||--o| workers : "1 thợ"
    workers ||--o{ worker_skills : "nhóm dịch vụ"
    workers ||--o{ worker_documents : "ảnh hồ sơ, chứng chỉ"
    workers ||--o{ order_offers : "được mời"
    orders ||--o{ order_offers : "lời mời"
    orders ||--o{ order_extra_quotes : "báo giá"
    orders ||--o{ order_photos : "ảnh"
    workers ||--o{ worker_transactions : "sổ ví"
    workers ||--o{ worker_withdrawals : "rút tiền"
    worker_withdrawals ||--o{ worker_transactions : "trừ ví"
```

| Bảng | Ý nghĩa | Cột đáng nhớ |
|---|---|---|
| `workers` | hồ sơ thợ (khoá = `users.id`) | `verification_status`, `submitted_at`, `is_online`, `current_location`, `location_updated_at`, `rating_avg`, `rating_count`, `experience_years`, `wallet_balance` |
| `worker_documents` | ảnh hồ sơ: CCCD 2 mặt, chân dung, chứng chỉ | `doc_type`, `status` (pending / approved / rejected), `reject_reason` |
| `order_offers` | lời mời | `score`, `distance_km`, `rank_position`, `status` (offered / accepted / rejected / expired / closed / cancelled), `expires_at` |
| `orders` (phần thợ) | đơn | `estimated_price`, `extra_amount`, `commission_amount`, `safety_checked_at` |
| `order_extra_quotes` | báo giá phát sinh | `status` (pending / approved / rejected / cancelled) |
| `worker_transactions` | sổ ví | `type` (earning / withdraw), `amount`, `balance_after` |

Không lưu những gì tính được: "thợ đang bận" = có đơn chưa xong; điểm tin cậy, tỷ lệ nhận đơn, tỷ lệ huỷ = đếm
`order_offers` 30 ngày; kinh nghiệm, số đơn hôm nay = đếm `orders`. Nhờ vậy số liệu không bao giờ lệch.

Toàn bộ CSDL: 1 file `migrations/1792500000000_init-schema.sql`, 21 bảng chia 7 nhóm, có chú thích.

## 6. Câu hỏi thường gặp

**Sao không tối ưu cho cả nhóm đơn cùng lúc?** Hệ thống ưu tiên đơn đặt trước (ai đặt trước được phục vụ trước), dễ giải thích
và công bằng với khách. Ở quy mô đồ án, hai đơn cùng tranh một thợ trong cùng 2 giây ít gặp. Tối ưu cho cả nhóm đơn bằng
thuật toán Hungarian (bài toán phân công) là hướng phát triển khi lượng đơn lớn.

**Vì sao chạy theo nhịp 2 giây?** Mỗi 2 giây hệ thống kiểm tra các đơn đang chờ: lời mời quá 60 giây thì cho hết hạn,
mời thợ tiếp theo, đơn chờ quá 15 phút thì huỷ. 2 giây đủ ngắn để khách không cảm thấy chờ.

**Điểm tin cậy là gì, sao thợ không thấy?** Gộp 2 thứ: khách chấm bao nhiêu sao (60 %) và thợ có giữ lời sau khi nhận đơn
không (40 %, tỷ lệ đơn không tự huỷ). Đây là số hệ thống dùng để xếp thợ, giống các app gọi xe / gọi thợ thật: tài xế thấy
số sao và tỷ lệ nhận / huỷ chuyến, không thấy điểm xếp hạng nội bộ. App thợ hiện số sao và tỷ lệ huỷ đơn ở tab Hồ sơ.

**Kinh nghiệm thợ tự khai thì có bị khai khống không?** Số năm thợ tự khai chỉ để khách và admin tham khảo (như phần tự
giới thiệu trên Thumbtack, TaskRabbit), **không dùng để ghép đơn**. Tiêu chí Kinh nghiệm dùng số đơn thợ đã làm xong trong
đúng nhóm dịch vụ của đơn, do hệ thống tự ghi nên không khai khống được — giống TaskRabbit cho khách xem "số việc đã làm trong
đúng hạng mục". Làm đủ 20 đơn cùng nhóm là đủ điểm. Tay nghề lúc đăng ký thì kiểm bằng giấy tờ: admin duyệt CCCD, ảnh chân
dung, chứng chỉ (xem mục 8).

**Thợ mới chưa làm đơn nào có bị lép vế mãi không?** Không: Kinh nghiệm chỉ chiếm 15 % và đủ điểm sau 20 đơn; số sao và tỷ lệ
được làm mượt nên thợ mới không bị điểm 0; tiêu chí Đơn hôm nay ưu tiên thợ ít việc trong ngày.

**App thợ hiện tỷ lệ gì?** Số sao, số đơn hoàn thành và **tỷ lệ huỷ đơn** = số đơn thợ nhận rồi tự huỷ / số đơn đã nhận, trong
30 ngày, là số thật (chưa nhận đơn nào thì hiện "—"). Huỷ sau khi nhận làm khách phải chờ tìm thợ lại nên cần nhắc thợ (Grab
cũng cho tài xế theo dõi tỷ lệ huỷ chuyến). Tỷ lệ nhận đơn và điểm tin cậy vẫn dùng khi ghép đơn nhưng không hiện: bỏ qua lời
mời là quyền của thợ (có thể đang bận), còn điểm tin cậy là số nội bộ để xếp thợ.

**Tại sao làm mượt số sao?** Thợ mới 1 lượt 5★ không nên vượt thợ cũ 100 lượt 4,8★. Coi như ai cũng có sẵn 5 lượt 4★:
thợ mới → 4,17★, thợ cũ → 4,76★. Thợ chưa có đánh giá tính như 4★ nên vẫn có cơ hội nhận đơn.

**Thợ bỏ qua nhiều / huỷ nhiều thì sao?** Bỏ qua nhiều → tỷ lệ nhận đơn giảm. Nhận rồi tự huỷ → tỷ lệ làm trọn giảm → điểm
tin cậy giảm. Cả hai làm điểm phù hợp thấp hơn nên ít được ưu tiên. Lời mời hệ thống tự đóng (đơn đã có thợ, khách huỷ,
thợ tắt nhận đơn) không bị tính. Cộng 3 lần "ảo" để thợ mới lỡ 1 lần không bị về 0.

**Hai đơn có thể cùng mời 1 thợ không?** Không. Trong 1 nhịp, thợ đã được mời thì không mời cho đơn khác; thợ đang giữ lời mời thì bị loại ở bước lọc;
vòng ghép chạy tuần tự (nhịp sau chờ nhịp trước xong).

**Hai thợ cùng bấm Nhận?** Mỗi lần chỉ mời 1 thợ / đơn. Kể cả thế, `acceptOffer` khoá dòng đơn (`SELECT ... FOR UPDATE`),
ai vào trước được, người sau nhận lỗi "Đơn đã có thợ khác nhận".

**Vị trí thợ lấy thế nào?** App gửi GPS 15 giây / lần khi đang nhận đơn hoặc đang làm đơn. Máy chủ chỉ giữ vị trí mới nhất;
cũ hơn 10 phút thì không ghép. Tìm thợ quanh khách bằng `ST_DWithin` có chỉ mục GiST.

**Sao admin không chỉnh được trọng số?** Đồ án chỉ cần 1 bộ thông số đã chọn có lý do (khoảng cách quan trọng nhất,
rồi tới chất lượng thợ). Cố định trong code thì dễ kiểm thử, dễ giải thích; muốn đổi chỉ sửa 1 dòng `WEIGHTS`.

**Có đặt lịch hẹn trước không?** Không. Đơn nào cũng là "gọi thợ ngay", để luồng ghép cặp đơn giản và đúng bài toán.

**Giá dịch vụ lấy ở đâu, phát sinh tính thế nào?** Mỗi dịch vụ có giá công cơ bản cố định trong `services.base_price`
(admin sửa ở trang Dịch vụ & bảng giá). Khách thấy giá này trước khi đặt; lúc đặt giá được chép vào `orders.estimated_price`
nên admin đổi giá sau này không ảnh hưởng đơn cũ. Đến nơi mà cần thay vật tư / làm thêm thì thợ báo giá phát sinh (nội dung
+ số tiền), khách đồng ý mới cộng vào đơn và thợ mới bắt đầu sửa được.

**Báo giá phát sinh chống gian lận thế nào?** Phát sinh phải được khách đồng ý **trước khi sửa**; thợ không thể bắt đầu sửa
khi khách chưa trả lời; mỗi đơn chỉ 1 báo giá được đồng ý. Ảnh trước / sau làm bằng chứng.

**Kiểm tra an toàn điện để làm gì?** Nghề điện có rủi ro điện giật: bắt thợ xác nhận 4 việc trước khi sửa. Có lưu thời điểm
xác nhận (`orders.safety_checked_at`) để tra lại khi có sự cố hay khiếu nại.

**Thợ đã duyệt muốn đổi CCCD?** Gửi ảnh mới; ảnh cũ vẫn có hiệu lực tới khi admin duyệt ảnh mới, nên thợ không bị gián đoạn
nhận đơn. Admin duyệt xong thì ảnh cũ tự xoá.

**Bản đồ biết nhà khách ở đâu? Có tự đoán từ địa chỉ chữ không?** Không đoán. Mỗi đơn lưu **toạ độ** (`orders.location`):
khi khách thêm địa chỉ, app khách lấy GPS của điện thoại rồi dịch ngược ra địa chỉ chữ (khách sửa lại được). Bản đồ trong app
thợ cắm ghim theo toạ độ; nút Dẫn đường mở Google Maps với đúng toạ độ đó (`destination=vĩ độ,kinh độ`). Google Maps tự đặt tên
điểm đến theo địa điểm gần toạ độ nhất, nên tên có thể là một cửa hàng ngay cạnh nhà khách — điểm đến vẫn đúng. Các app gọi xe
cũng dẫn đường theo toạ độ vì địa chỉ chữ ở Việt Nam hay viết tắt, thiếu ngõ ngách.

**Màn "Vị trí của tôi" lấy địa chỉ chữ ở đâu?** Dịch ngược toạ độ ngay trên điện thoại (`expo-location`: Android dùng Geocoder
của Google Play Services, iPhone dùng của Apple), không cần khoá API, không qua máy chủ.

**Quên mật khẩu gửi mã thế nào?** Thợ nhập email đã đăng ký → máy chủ tạo mã 6 số (lưu dạng băm trong
`password_reset_codes`, hết hạn sau 15 phút, sai 5 lần thì khoá mã, 1 phút mới gửi lại được) → gửi email qua SMTP (thư viện
nodemailer; dùng Gmail thì tạo "Mật khẩu ứng dụng"). Không nói email có tồn tại hay không, để người ngoài không dò được tài khoản.
Chạy thử mà chưa cấu hình email thì mã hiện ngay trên app (ô vàng), bản chạy thật (production) không bao giờ trả mã về app.

**Mã đơn?** `TN` + số thứ tự đơn, ít nhất 5 chữ số (VD `TN00166`), quá 99.999 đơn thì tự dài thêm nên không bao giờ trùng.
Ngắn để thợ và khách đọc cho nhau qua điện thoại; ngày đặt đã có trong đơn nên không cần nhét vào mã.

**Rút tiền có liên kết API ngân hàng không?** Không. Tiền trong đồ án là mô phỏng: thanh toán MoMo / VNPay của khách là bản
giả lập (chưa nối cổng thanh toán thật), ví thợ là số dư trong CSDL. Lệnh rút trừ ví ngay và chờ admin duyệt; ngoài đời admin
(kế toán) chuyển khoản rồi bấm duyệt, từ chối thì tiền hoàn lại ví. Muốn tự động thì nối API chuyển tiền của ngân hàng dành cho
doanh nghiệp: ngân hàng có API tra tên chủ tài khoản và chuyển nhanh liên ngân hàng Napas 247 (VD gói API chuyển khoản của OCB),
lúc đó bước "admin duyệt" gọi API chuyển tiền thay cho chuyển khoản tay. Phần sổ ví (`worker_transactions`, chống ghi trùng,
không âm) giữ nguyên.

**Nền tảng kiếm tiền từ đâu? Phí 15 % để làm gì?** Mỗi đơn khách trả, nền tảng giữ 15 % (hoa hồng), thợ nhận 85 %. Đây là
mô hình của các app gọi thợ / gọi xe (thu phần trăm trên mỗi đơn). Thợ thấy trước số tiền thực nhận ngay trên lời mời; web
quản trị dùng số hoa hồng này để báo cáo doanh thu nền tảng. Mức 15 % đặt ở `src/config/settings.js`.

**Tiền vào ví thợ lúc nào, có bị cộng 2 lần không?** Khi cổng thanh toán báo thành công. Chỉ mục duy nhất `(order_id, type)`
chặn ghi trùng; ví có ràng buộc không âm.

**Thợ huỷ thì sao?** Chưa tới nơi: đơn quay lại tìm thợ khác (không mời lại thợ đó). Đã tới: đơn huỷ luôn. Đang sửa: không huỷ được.
Lần huỷ được tính vào tỷ lệ làm trọn của điểm tin cậy.

**Sửa xong mà hỏng lại thì sao? App thợ có bảo hành không?** Khách gửi yêu cầu bảo hành / khiếu nại ở app khách, admin xử lý ở
trang Khiếu nại (liên hệ thợ, khách nếu cần). App thợ không có phần bảo hành để giữ phạm vi gọn; hướng phát triển là admin duyệt
yêu cầu thì tạo đơn bảo hành 0đ giao lại cho đúng thợ cũ.

**Kiểm thử thế nào?** `npm test`: 35 bài chạy trên PostgreSQL + PostGIS thật (luồng đơn đầy đủ có an toàn điện, ghép cặp,
báo giá, ví, rút tiền, hồ sơ & gửi lại ảnh, quên mật khẩu, realtime) và kiểm tra hàm điểm phù hợp.

## 7. Kịch bản demo (5 phút)

Chuẩn bị: mở Docker Desktop (backend + CSDL tự chạy; muốn dữ liệu demo mới: `docker compose down -v` rồi `docker compose up -d`), mở app thợ bằng Expo Go, web quản trị, app khách.

1. **App thợ** (`tho@thonhanh.vn`): bật nhận đơn. **App khách** (`khach@thonhanh.vn`) đặt đơn → lời mời hiện trên app thợ
   sau ≤ 2 giây (thấy dịch vụ, khoảng cách, thực nhận dự kiến, đếm ngược) → Nhận.
2. Vuốt "Bắt đầu di chuyển" → vuốt "Đã đến nơi" → **Báo giá phát sinh** → khách đồng ý → tick 4 mục **an toàn điện**
   → vuốt "Bắt đầu sửa" → chụp ảnh sau → vuốt "Hoàn thành".
3. Khách trả MoMo sandbox → app thợ hiện thông báo, tab Thu nhập thấy +85 % → khách đánh giá.
4. Thu nhập → Rút tiền → web quản trị duyệt → app thợ có thông báo.
5. Web quản trị → Đơn hàng → chi tiết đơn: bảng lời mời (thợ, thứ hạng, điểm, kết quả).
6. Thợ mới: đăng ký → màn Hoàn thiện hồ sơ → gửi hồ sơ → web quản trị duyệt từng ảnh.
7. Slide: công thức điểm phù hợp 5 tiêu chí và ví dụ tính ra 0,788.

Không có máy thứ hai làm thợ: `docker compose exec api npm run bots` (thợ ảo tự nhận và làm đơn).

## 8. Nghiên cứu ứng dụng thực tế (đã áp dụng vào thiết kế)

| Ứng dụng | Họ làm gì | Thợ Nhanh áp dụng |
|---|---|---|
| TaskRabbit (gọi thợ, Mỹ) | Khách xem "số việc thợ đã làm trong đúng hạng mục", đánh giá, ảnh việc cũ; phần tự giới thiệu kinh nghiệm là tuỳ chọn. Xếp hạng theo hiệu suất trên nền tảng (việc hoàn thành, nhận / huỷ, đánh giá; số liệu 30 ngày) | Kinh nghiệm = số đơn đã làm xong cùng nhóm dịch vụ; số liệu nhận / huỷ đơn tính 30 ngày; số năm tự khai chỉ để tham khảo |
| Thumbtack (gọi thợ, Mỹ) | Đánh giá là phần quan trọng nhất của hồ sơ; giấy phép hành nghề và kiểm tra lý lịch hiện thành huy hiệu riêng | Điểm tin cậy lấy 60 % từ số sao; giấy tờ, chứng chỉ do admin duyệt |
| bTaskee (giúp việc, Việt Nam) | Làm bài kiểm tra kiến thức trong app đối tác → nộp giấy tờ, phỏng vấn tại văn phòng → làm 1 việc thử → mới nhận việc | Thợ chưa được duyệt không nhận đơn; admin duyệt từng giấy tờ. Phỏng vấn, làm thử: hướng phát triển |
| Urban Company (gọi thợ, Ấn Độ) | Đào tạo khi nhận đối tác (có học phần an toàn), chứng nhận kỹ năng theo chương trình quốc gia | Bắt tick 4 mục an toàn điện trước khi sửa; chứng chỉ nghề trong hồ sơ |
| Grab (gọi xe, Việt Nam) | Tài xế theo dõi tỷ lệ nhận chuyến và tỷ lệ huỷ chuyến theo ngày / tuần; không đạt bị xử lý theo quy tắc ứng xử | App thợ hiện tỷ lệ huỷ đơn; tỷ lệ nhận đơn dùng trong điểm ghép |

Nguồn:
- [TaskRabbit — How search ranking & Tasker analytics work](https://www.taskrabbit.com/blog/how-search-ranking-tasker-analytics-work/)
- [TaskRabbit — How Do I Know Which Tasker Is Best for My Task?](https://support.taskrabbit.com/hc/articles/360050012971)
- [Thumbtack — Profile 101](https://pro-center.thumbtack.com/stories/profile-101)
- [bTaskee — Be our Tasker](https://www.btaskee.work/en-TH/be-our-tasker/)
- [Urban Company — Service Partner Enablement](https://investorrelations.urbancompany.com/announcements-and-highlights/service-partner-enablement)
- [Grab — Hướng dẫn theo dõi Tỷ lệ Nhận chuyến & Tỷ lệ Hủy chuyến](https://www.grab.com/vn/blog/hdtheodoitylenhanhuychuyen/)
- [OCB Open API — gói chuyển khoản cho doanh nghiệp](https://developer.api.ocb.com.vn/corporate/vi/product/7434)
