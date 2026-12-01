# API App Thợ (`/api/worker`) — thành viên B

45 endpoint, khai báo trong `src/routes/worker/index.js`. Quy ước chung (giống API app khách):

- Đăng nhập trả `{ token, user }` (JWT, role `worker`); các API còn lại gửi `Authorization: Bearer <token>`.
- Lỗi luôn là `{ "message": "..." }` tiếng Việt, app hiện thẳng. Danh sách trả `{ items, total, page, pageSize }`.
- Giờ dạng ISO 8601 (UTC); app tự đổi sang giờ Việt Nam. Tiền là số nguyên VND. Toạ độ dùng `latitude` / `longitude`.
- **Không có tiền mặt**: khách trả MoMo / VNPay trên app khách → 85 % vào ví thợ → thợ rút về ngân hàng.

## Endpoint

### Không cần đăng nhập

| Method & path | Ghi chú |
|---|---|
| `POST /auth/register` `{ full_name, email, password }` | mật khẩu 8–72 ký tự, có chữ và số, không quá phổ biến |
| `POST /auth/login` `{ identifier, password }` | identifier = email hoặc SĐT; không phải tài khoản thợ → 403 |
| `POST /auth/forgot-password` `{ email }` | gửi mã 6 số qua email (máy chưa cấu hình email thì trả mã trong `debug_code`, chỉ khi chạy thử) |
| `POST /auth/reset-password` `{ email, code, new_password }` | đặt lại mật khẩu bằng mã |
| `GET /catalog/categories` · `GET /catalog/services` | 4 nhóm dịch vụ nghề điện · các việc cụ thể kèm giá công cơ bản |

### Tài khoản, hồ sơ

| Method & path | Ghi chú |
|---|---|
| `GET /auth/me` · `POST /auth/change-password` `{ old_password, new_password }` | |
| `GET /me` | `user`, `profile` (`review_state`, số năm tự khai, sao, `cancel_rate` = tỷ lệ tự huỷ 30 ngày (null nếu chưa nhận đơn), `acceptance_rate`, `is_busy`…), `skills`, `documents` (mới → cũ), `bank_account`, `onboarding` (`missing`, `can_submit`, `reject_reasons`…), `settings` (phí 15 %, rút tối thiểu) |
| `PATCH /profile` `{ full_name?, phone?, avatar_url?, bio?, experience_years? }` | trả lại `/me` |
| `PUT /skills` `{ category_ids: [...] }` | nhóm dịch vụ nhận làm (`worker_skills`), trả lại danh sách nhóm đã lưu. Nhóm admin đã tắt (hoặc không còn dịch vụ nào bật) không tính là nhóm đang nhận, lưu lần sau tự bị bỏ |
| `POST /documents` `{ doc_type, file_url }` · `DELETE /documents/:id` | xem mục **Giấy tờ** bên dưới |
| `POST /verification/submit` | đủ SĐT + nhóm dịch vụ + 3 ảnh bắt buộc → chờ admin duyệt |
| `PUT /bank-account` `{ bank_name, account_number, account_holder }` | tài khoản nhận tiền rút |

### Nhận đơn

| Method & path | Ghi chú |
|---|---|
| `GET /home` | `availability` (offline / online / busy), `review_state`, `blockers` (lý do chưa bật được), `today` / `week` (số đơn, thực nhận), `active_job`, `current_offer`, số thông báo chưa đọc |
| `PATCH /availability` `{ online, latitude?, longitude? }` | bật cần hồ sơ đã duyệt, SĐT, nhóm dịch vụ, vị trí mới; tắt thì lời mời đang giữ bị đóng. Đang làm đơn mà tắt = "không nhận đơn mới khi xong việc này" |
| `PATCH /location` `{ latitude, longitude }` | app gửi 15 giây / lần khi đang nhận đơn hoặc đang làm đơn; đang làm đơn thì đẩy `worker:location` cho khách |
| `GET /offers/current` | lời mời đang chờ (null nếu không có): đơn, khoảng cách, thực nhận dự kiến, giây còn lại. Không trả điểm phù hợp |
| `POST /offers/:offerId/accept` · `POST /offers/:offerId/reject` | ai nhận trước được đơn (409 nếu đã có thợ khác / hết giờ) |

### Đơn của tôi

| Method & path | Ghi chú |
|---|---|
| `GET /orders?group=active\|completed\|cancelled\|history` | 3 tab Đang làm / Hoàn thành / Đã huỷ (kể cả đơn thợ tự huỷ đã chuyển cho thợ khác) |
| `GET /orders/:id` | khách, ảnh, báo giá, chi phí, thanh toán, đánh giá, diễn biến + các cờ `next_status`, `can_cancel`, `can_quote`, `has_pending_quote`, `needs_safety_check`, `needs_after_photo`… |
| `POST /orders/:id/status` `{ status, safety_confirmed? }` | `on_the_way → arrived → in_progress → completed`. Bắt đầu sửa cần `safety_confirmed: true` (đã tick 4 mục an toàn điện, lưu `orders.safety_checked_at`) và không còn báo giá chờ khách; hoàn thành cần ≥ 1 ảnh sau khi sửa |
| `POST /orders/:id/cancel` `{ reason }` | chưa tới nơi: đơn quay lại tìm thợ khác; đã tới: huỷ đơn; đang sửa: không huỷ được |
| `POST /orders/:id/photos` `{ kind: before\|after, urls[] }` · `DELETE /orders/:id/photos/:photoId` | tối đa 6 ảnh mỗi loại |
| `POST /orders/:id/extra-quotes` `{ description, amount }` | báo giá phát sinh: **chỉ khi đã đến nơi, trước khi sửa**; 1 báo giá chờ một lúc; tối đa 1 báo giá được đồng ý |
| `POST /orders/:id/extra-quotes/:quoteId/cancel` | thợ rút lại báo giá đang chờ |
| `GET /orders/:id/messages?before_id=` · `POST /orders/:id/messages` `{ content?, image_url? }` · `POST /orders/:id/messages/read` | chat, dùng chung bảng `messages` với app khách |

### Thu nhập, ví, đánh giá, thông báo

| Method & path | Ghi chú |
|---|---|
| `GET /earnings/summary?period=today\|week\|month` | thực nhận, số đơn đã thanh toán, phí nền tảng, biểu đồ theo ngày |
| `GET /earnings` | từng đơn đã được trả tiền |
| `GET /wallet` | số dư, số rút được, mức rút tối thiểu, ngân hàng |
| `GET /wallet/transactions?kind=all\|in\|out` | lịch sử ví, 3 tab Toàn bộ / Tiền vào / Tiền rút; dòng rút tiền kèm mã giao dịch |
| `POST /wallet/withdrawals` `{ amount }` | rút tối thiểu 50.000đ, cần ngân hàng, không vượt số dư; trừ ví và thành công ngay (giả lập chuyển khoản, mã `SANDBOX-WD-...`), có thông báo "Rút tiền thành công" |
| `GET /reviews?rating=` | đánh giá của khách + tổng hợp (trung bình, số lượt, phân bố sao) |
| `GET /notifications` · `PATCH /notifications/read-all` · `PATCH /notifications/:id/read` | |

Dùng chung: `POST /api/uploads` (multipart `file`, JPG/PNG/WEBP/HEIC ≤ 8 MB) trả `{ url }`; `GET /media/...`; `GET /api/health`.

## Giấy tờ (`worker_documents`)

| Loại | Quy tắc |
|---|---|
| `id_card_front`, `id_card_back`, `portrait` (bắt buộc) | **Chưa được duyệt:** gửi lại là thay ảnh cũ, gỡ được. **Đã được duyệt:** gửi ảnh mới thì ảnh mới ở trạng thái chờ duyệt, ảnh cũ vẫn dùng (thợ vẫn nhận đơn); gửi tiếp là thay ảnh mới đó; ảnh đã duyệt không gỡ được, chỉ thay |
| `certificate` (không bắt buộc) | thêm / gỡ bất cứ lúc nào, tối đa 5 (không tính ảnh bị từ chối) |

Admin duyệt ảnh mới → ảnh cũ cùng loại tự xoá (`dropReplacedDocs` trong `services/admin/worker.service.js`). Đang chờ duyệt
mà gỡ 1 ảnh bắt buộc thì hồ sơ phải gửi lại.

## Luồng báo giá phát sinh

```
Đã đến nơi ── thợ xem tình trạng
   ├─ không phát sinh ─────────────────────────────> tick an toàn điện -> "Bắt đầu sửa" (giá cơ bản)
   └─ có phát sinh -> gửi báo giá -> chờ khách (chưa bắt đầu sửa được, thợ rút lại được)
          ├─ khách đồng ý  -> cộng vào orders.extra_amount -> tick an toàn điện -> bắt đầu sửa
          └─ khách từ chối -> thợ báo giá lại / làm theo giá cơ bản / huỷ đơn
Sau khi bắt đầu sửa: không báo giá thêm được.
```

Giá công cơ bản của mỗi dịch vụ nằm ở `services.base_price` (admin sửa trên web quản trị). Lúc khách đặt, giá được chép vào
`orders.estimated_price` nên đổi giá sau này không ảnh hưởng đơn cũ. Khách trả = `estimated_price + extra_amount`; thợ nhận
phần đó trừ 15 %.

## Realtime (Socket.IO, cùng cổng API)

`io('http://<server>:3000', { auth: { token } })`

| Sự kiện | Payload | Khi nào |
|---|---|---|
| `offer:new` | `{ offer_id, order_id, expires_at }` | có lời mời nhận đơn |
| `offer:closed` | `{ offer_id, order_id }` | lời mời hết giờ / đơn đã có thợ / khách huỷ |
| `order:updated` | `{ order_id, status }` | khách duyệt báo giá, thanh toán, huỷ đơn… |
| `message:new` | Message | tin nhắn mới |
| `notification:new` | Notification | có thông báo (app hiện toast; `verification` → tải lại hồ sơ, `payment` → tải lại ví) |

## Trạng thái hồ sơ (`review_state`)

| Giá trị | Nghĩa |
|---|---|
| `not_submitted` | chưa gửi hồ sơ: vào app được (màn Hoàn thiện hồ sơ) nhưng chưa bật nhận đơn được |
| `pending` | đã gửi, chờ admin duyệt; vẫn thay / gỡ ảnh được |
| `rejected` | bị từ chối / bị bỏ duyệt: xem lý do, thay ảnh rồi gửi lại |
| `approved` | đã duyệt: nhận đơn được; gửi ảnh mới thì chờ admin duyệt từng ảnh |

## API admin liên quan (cookie admin)

| Method & path | Ghi chú |
|---|---|
| `GET /api/admin/workers/:id` | có `documents` kèm `is_current` (ảnh mới nhất mỗi loại; chứng chỉ luôn là ảnh hiện hành) |
| `PATCH /api/admin/workers/:id/verification` · `PATCH /api/admin/workers/:id/documents/:docId` | duyệt cả hồ sơ / từng ảnh; duyệt xong thì xoá ảnh cũ bị thay |
| `GET /api/admin/withdrawals` | lịch sử rút tiền, chỉ xem (`src/routes/admin/withdrawal.routes.js`) |
