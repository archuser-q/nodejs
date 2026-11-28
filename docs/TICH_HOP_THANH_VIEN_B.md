# Phần của thành viên B và những thay đổi các bạn cần biết

Phần B: **app thợ** (`ReactJS/thonhanh-worker-app`), **thuật toán ghép cặp** (backend `src/algorithms`, `src/services/matching`),
API `/api/worker`. Quy tắc làm việc chung: `CLAUDE.md`. Bản đồ code: `docs/KIEN_TRUC.md`.

## 1. Đã thống nhất

- Chỉ dịch vụ thợ điện (4 nhóm). Không nhận tiền mặt: khách trả MoMo / VNPay → 85 % vào ví thợ → thợ rút về ngân hàng.
- **1 cách ghép duy nhất, thông số cố định trong code**: mỗi 2 giây xét các đơn đang chờ theo thứ tự đặt
  (đặt trước xét trước), mỗi đơn mời thợ có điểm phù hợp 5 tiêu chí cao nhất còn rảnh (`docs/MATCHING.md`).
  Không có trang cấu hình, không có tab Thử nghiệm.
- **Điểm tin cậy chỉ chạy trong backend** (0,6 × sao làm mượt + 0,4 × tỷ lệ làm trọn đơn), app thợ không hiển thị.
- **Không đặt lịch hẹn**: đơn nào cũng là gọi thợ ngay.
- Báo giá phát sinh chỉ lúc thợ **đã đến, trước khi sửa**; khách đồng ý thì cộng vào đơn.
- Trước khi sửa, thợ phải tick 4 mục **an toàn điện** (lưu `orders.safety_checked_at`).
- Thợ chưa được duyệt vẫn vào app (màn Hoàn thiện hồ sơ), chỉ không bật nhận đơn được.
- Backend chạy bằng `npm`; CSDL chạy bằng PostgreSQL cài sẵn hoặc Docker (`docker-compose.yml`, chỉ có CSDL). App thợ chỉ chạy trên điện thoại (Expo Go), không có bản web.

## 2. Những gì đã bỏ (17–26/11/2026, theo góp ý của giảng viên)

Giao diện app thợ giữ nguyên bản gốc 15/11, chỉ bỏ các mục dưới đây và các dòng chú thích dài.

| Bỏ | Lý do |
|---|---|
| Hạng thợ Đồng / Bạc / Vàng / Kim cương; màn Hiệu suất làm việc | khó giải thích; điểm tin cậy chỉ dùng trong backend |
| 3 chế độ ghép (tức thời / theo lô / tự động), số thợ mời mỗi đợt | nhiều tham số, khó demo |
| Trang Ghép cặp của web quản trị (cấu hình trọng số + tab Thử nghiệm) | admin không cần chỉnh |
| Bảng hàng đợi `order_dispatches` | đơn `matching` chưa có lời mời đang chờ chính là hàng đợi |
| Đặt lịch hẹn (`orders.scheduled_at`), nhắc lịch, kiểm tra trùng giờ | thêm nhiều nhánh xử lý cho bộ ghép |
| Bán kính nhận việc riêng của từng thợ | dùng chung bán kính 10 km |
| Vết di chuyển của thợ (`worker_location_logs`) | chỉ cần vị trí mới nhất để ghép và để khách theo dõi |
| Cột `workers.is_busy`, `workers.acceptance_rate` | tính lúc cần từ `orders` / `order_offers`, không lưu nên không lệch |
| Giấy tờ loại "khác" | còn 3 ảnh bắt buộc + chứng chỉ (tối đa 5) |
| Ví: nạp tiền, điều chỉnh, tự duyệt rút tiền | ví chỉ có `earning` / `withdraw` / `refund`; mọi lệnh rút chờ admin duyệt |
| Báo cáo sự cố của thợ, Trung tâm trợ giúp, khiếu nại đánh giá | không có quy trình xử lý rõ ở phía admin |
| Bảng giá vật tư cố định khi báo giá phát sinh | thợ nhập nội dung + số tiền, khách đồng ý là đủ |
| App thợ: Google / Facebook, push, màn Máy chủ, bản web | không cần cho đồ án |
| App thợ: phần bảo hành (dòng "Bảo hành … đến …" ở đơn đã xong, thông báo "Khách yêu cầu bảo hành") | thợ không làm gì được với bảo hành; bảo hành do admin xử lý ở trang Khiếu nại |
| Docker cho backend | backend chạy bằng `npm` đơn giản hơn khi demo; Docker chỉ còn dùng để chạy CSDL (tuỳ chọn) |
| Hungarian, Greedy, script thực nghiệm (26/11) | thay bằng cách tham lam theo thứ tự đặt: đơn đặt trước xét trước, mời thợ điểm cao nhất còn rảnh; dễ giải thích, đơn đặt trước không bị đơn sau lấy mất thợ |
| Bảng `worker_bank_accounts` (26/11) | mỗi thợ chỉ 1 tài khoản nên gộp thành 4 cột `bank_*` trong `workers`; API không đổi |

## 3. CSDL

`migrations/` chỉ có **1 file** `1792500000000_init-schema.sql`. CSDL tạo từ bản trước phải xoá đi tạo lại:
`npm run db:reset` (tạo lại bảng + dữ liệu mẫu).

## 4. API đã đổi (để các bạn đối chiếu)

**Web quản trị** — mình đã sửa sẵn trong `ReactJS/dashboard` để không trang nào lỗi:

- Bỏ `/api/admin/matching-config` (GET / PUT / sandbox) và `/api/admin/dispatch/status`; xoá trang Ghép cặp và mục menu.
- Chi tiết đơn: bỏ `trail`, `dispatch`, `scheduled_at` (vẫn còn `offers[]`: thợ, thứ hạng, điểm, kết quả).
- Bản đồ giám sát: bỏ `scheduled_at`, `dispatch_candidates` (còn `dispatch_offers`, `live_offers`).
- Thợ: `is_busy`, `acceptance_rate` vẫn trả về nhưng là số tính ra; giấy tờ có 3 loại bắt buộc + `certificate`,
  mỗi ảnh có `is_current`; thợ đã duyệt gửi ảnh mới thì admin duyệt từng ảnh (duyệt xong ảnh cũ tự xoá).
- Rút tiền: `/api/admin/withdrawals` (file `src/routes/admin/withdrawal.routes.js`).
- Giao dịch ví: chỉ `earning`, `withdraw`, `refund`. Thanh toán: chỉ `momo`, `vnpay`.

**App khách** — mình đã sửa sẵn trong `ReactJS/thonhanh-customer-app`:

- Đặt đơn: bỏ `scheduled_at` (màn Đặt dịch vụ không còn ô chọn giờ hẹn).
- Đơn đang tìm thợ: `searching = { offers_sent, deadline_at }`.
- Thợ: bỏ `has_certificate`.
