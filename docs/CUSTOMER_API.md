# API App Khách hàng (`/api/customer`)

Dùng chung backend, CSDL và quy ước với app thợ (`docs/WORKER_API.md`) và web quản trị:

- Đăng nhập trả `{ token, user }` (JWT, mặc định 30 ngày, role `customer`); các API còn lại gửi `Authorization: Bearer <token>`.
- Trả JSON trực tiếp. Lỗi luôn là `{ "message": "..." }` bằng tiếng Việt, app hiển thị thẳng.
- Danh sách phân trang trả `{ items, total, page, pageSize }`, query `?page=1&pageSize=10`.
- Giờ trả ISO 8601 (UTC); app tự đổi sang giờ Việt Nam. Tiền là số nguyên VND. Toạ độ của app khách dùng `lat` / `lng`.
- Phạm vi chỉ gồm **dịch vụ của thợ điện** (4 nhóm: Sửa chữa điện · Lắp đặt thiết bị điện · Đồ điện gia dụng · Đi dây & tủ điện).

## Chạy thử

```bash
docker compose up -d --build   # CSDL + backend + dữ liệu demo (khách khach@thonhanh.vn / 12345678, SĐT 0912000001)
```

## Endpoint

| Nhóm | Method & path | Ghi chú |
|---|---|---|
| Đăng nhập | `POST /auth/register` `{ full_name, email, phone?, password }` | mật khẩu dùng chung `password()` với app thợ: 8–72 ký tự, có cả chữ và số, chặn mật khẩu quá phổ biến (áp cho cả đổi / đặt lại mật khẩu); cần ít nhất email hoặc SĐT (app gửi cả hai); trả `{ token, user }` |
| | `POST /auth/login` `{ identifier, password }` | identifier = email hoặc SĐT; tài khoản thợ / admin → 403 |
| | `POST /auth/forgot-password` `{ email }` · `POST /auth/reset-password` `{ email, code, new_password }` | mã 6 số qua email, 15 phút, sai 5 lần thì huỷ; chưa có SMTP và không phải production thì trả `debug_code` |
| | `GET /auth/me` | `{ user }` |
| | `POST /auth/change-password` `{ old_password, new_password }` | sai mật khẩu cũ → 400 |
| Hồ sơ | `PATCH /profile` `{ full_name?, email?, phone?, avatar_url? }` | email/SĐT không trùng người khác; không bỏ được cả email lẫn SĐT |
| Địa chỉ | `GET /addresses` · `POST /addresses` `{ label?, address_text, lat, lng, is_default? }` | địa chỉ đầu tiên tự làm mặc định |
| | `PATCH /addresses/:id` · `DELETE /addresses/:id` | |
| Danh mục | `GET /catalog/categories` · `GET /catalog/services?category_id=&search=` | không cần đăng nhập |
| Đơn | `POST /orders` `{ service_id, address_id, description?, image_urls? }` | xem "Quy tắc đặt đơn" bên dưới; trả chi tiết đơn |
| | `GET /orders?group=active\|completed\|cancelled` · `GET /orders/:id` | chi tiết: `history`, `extra_quotes`, `payments`, `review`, `photos`, `searching`, thợ, các cờ `can_cancel`, `can_pay`, `can_review`. Chỉ đọc, không ghi CSDL |
| | `POST /orders/:id/cancel` `{ reason }` | chỉ khi `pending / matching / accepted` (đóng lời mời đang chờ bằng `closeOrderOffers`, báo `offer:closed` cho thợ) |
| | `GET /orders/:id/tracking` | vị trí thợ (khi đơn đang chạy) |
| | `POST /orders/:id/quotes/:quoteId/approve` · `.../reject` | báo giá phát sinh đang `pending` (thợ rút thì thành `cancelled`) |
| Chat | `GET /orders/:id/messages?before_id=&limit=` · `POST /orders/:id/messages` `{ content?, image_url? }` · `POST /orders/:id/messages/read` | gửi chữ, ảnh hoặc cả hai; ảnh tải qua `POST /api/uploads` |
| Thanh toán | `POST /orders/:id/payments` `{ method: momo\|vnpay }` | chỉ khi đơn `completed`. Không nhận tiền mặt: phương thức khác → 400 |
| | `POST /payments/:id/sandbox-confirm` | giả lập MoMo/VNPay, tắt ở production. Mọi thanh toán thành công đi qua `settlePayment()` → `recordPaidOrder()` (ví thợ, hoa hồng) |
| | `GET /payments` | lịch sử giao dịch |
| Đánh giá | `POST /orders/:id/review` `{ rating 1-5, comment? }` · `GET /reviews` | cập nhật `rating_avg`, `rating_count` của thợ |
| Thợ | `GET /workers/:id` | hồ sơ công khai: số sao, số đơn, năm kinh nghiệm, nhóm dịch vụ, 5 đánh giá gần nhất |
| Thông báo | `GET /notifications?unread_only=` · `GET /notifications/unread-count` · `PATCH /notifications/:id/read` · `PATCH /notifications/read-all` | |

Dùng chung với app thợ: `POST /api/uploads` (multipart, trường `file`, cần đăng nhập, ảnh ≤ 8 MB) trả `{ url }`; ảnh phục vụ ở `/media/...`.

### Quy tắc đặt đơn

- **Cần số điện thoại** (để thợ gọi khi đến). Chưa có SĐT → 400, app nhắc thêm SĐT trước.
- Đơn nào cũng là gọi thợ ngay; hệ thống tự tìm thợ (`docs/MATCHING.md`).
- **Còn đơn đã hoàn thành mà chưa thanh toán** → 400 "Bạn chưa thanh toán đơn TN…". App khách mở đơn đó để khách trả trước.
- **Ảnh tình trạng** `image_urls`: tối đa 6 URL ảnh đã tải lên. App thợ hiển thị trong lời mời và chi tiết đơn.
- Đơn lưu xong ở trạng thái `matching`; mời thợ, hết giờ, mời thợ khác, huỷ đơn chờ quá 15 phút do vòng ghép chạy nền lo.
- Thợ huỷ khi chưa tới nơi: đơn quay về `matching`, `worker = null` và được tìm thợ khác; app khách đưa người dùng về màn "Thợ phù hợp".

### Trường `searching`

Có khi đơn đang `matching`: `{ deadline_at }` (giờ hệ thống tự huỷ nếu chưa có thợ nhận).
App hiển thị "Đang tìm thợ gần bạn · chờ tối đa tới HH:MM".

## Realtime (Socket.IO, cùng cổng với API)

```js
const socket = io('http://<server>:3000', { auth: { token } });
```

| Sự kiện | Payload | Khi nào |
|---|---|---|
| `order:updated` | `{ order_id, status }` | thợ nhận đơn / đổi trạng thái / huỷ, báo giá, ảnh, thanh toán |
| `worker:location` | `{ order_id, lat, lng, updated_at }` | thợ đang làm đơn gửi vị trí (app thợ gửi định kỳ) |
| `message:new` | Message | có tin nhắn trong đơn |
| `notification:new` | Notification | có thông báo mới (`type`: `order`, `quote`, `chat`, `payment`) |

## Cấu trúc phần App Khách hàng

```
src/routes/customer/index.js              router /api/customer
src/controllers/customer/*.controller.js  kiểm tra dữ liệu vào (dùng utils/validate.js)
src/services/customer/
  auth.service.js         đăng ký/đăng nhập email-SĐT, quên / đổi mật khẩu
  account.service.js      hồ sơ, địa chỉ, xem danh mục
  order.service.js        tạo / xem / huỷ đơn, tracking, duyệt báo giá
  interaction.service.js  chat, thanh toán, đánh giá, hồ sơ thợ
  common.js               transaction, phân trang, hằng trạng thái
src/middlewares/requireCustomer.js        xác thực Bearer token
test/customer-app.test.js                 kiểm thử tích hợp phần app khách (chạy trong npm test)
```
