# API web quản trị bổ sung khi ghép với app thợ

Tất cả dùng cookie admin (`requireAdmin`) như các API dashboard cũ. Lỗi trả `{ "message": "..." }` tiếng Việt.

| Method & path | Ghi chú |
|---|---|
| `GET /api/admin/workers?review=needed` | hàng chờ duyệt: hồ sơ đã bấm "Gửi hồ sơ" (`submitted_at` khác null) + thợ đã duyệt gửi ảnh mới. Xếp theo `submitted_at` (gửi trước duyệt trước). Mỗi dòng có thêm `submitted_at`, `is_busy` (tính từ đơn đang làm), `pending_docs`, `needs_review` |
| `GET /api/admin/workers/:id` | thêm `worker.submitted_at`, `verified_by_name`, `location_updated_at`, `acceptance_rate` (tính từ lời mời 30 ngày); `documents[]` (CCCD 2 mặt, chân dung, chứng chỉ; `reviewed_by_name`, `is_current` = ảnh mới nhất của loại đó, chứng chỉ luôn là ảnh hiện hành); `bankAccount` |
| `PATCH /api/admin/workers/:id/documents/:docId` `{ status: approved\|rejected, reject_reason? }` | **duyệt từng ảnh**. Từ chối bắt buộc có lý do, lưu vào `worker_documents.reject_reason` (app thợ hiện dưới đúng ảnh đó). Thợ đã được duyệt thì báo ngay; hồ sơ đang chờ thì đợi admin chốt cả hồ sơ mới báo. Không cho từ chối ảnh hợp lệ duy nhất khi thợ đang hoạt động. Duyệt ảnh thợ gửi lại thì ảnh cũ cùng loại tự xoá |
| `PATCH /api/admin/workers/:id/verification` `{ status, note? }` | **duyệt** chỉ duyệt các ảnh đang chờ và báo lỗi nếu còn thiếu ảnh hợp lệ; **từ chối** đổi trạng thái hồ sơ + ghi lý do, tắt nhận đơn của thợ |
| `GET /api/admin/workers/:id/orders?group=active\|completed\|cancelled&page&pageSize` | đơn của thợ, kèm số sao khách chấm; `counts` đếm cả 3 nhóm |
| `GET /api/admin/workers/:id/reviews?rating=1..5&page&pageSize` | đánh giá của thợ, phân trang; `summary` = điểm trung bình, số lượng, phân bố 1–5 sao |
| `GET /api/admin/finance/transactions?workerId&type&from&to&search&page&pageSize` | biến động ví thợ (`earning`, `withdraw`, `refund`); `summary` = tổng tiền theo loại trong bộ lọc. Ngày `YYYY-MM-DD` theo giờ VN |
| `GET /api/admin/finance/payments?method&status&from&to&search&page&pageSize` | thanh toán của khách theo đơn (MoMo / VNPay) để đối soát; `summary` = tổng theo phương thức + trạng thái |
| `PATCH /api/admin/complaints/:id` | sau khi cập nhật, báo cho khách gửi khiếu nại (`type: complaint`, `data.order_id`) |
| `GET /api/admin/orders/:id` | thêm `photos` (ảnh trước / sau của thợ), `offers` (lịch sử lời mời: thợ, thứ hạng trong danh sách ứng viên, điểm, khoảng cách, kết quả `offered/accepted/rejected/expired/closed/cancelled`) |
| `GET /api/admin/monitor/map` | bản đồ giám sát: `orders` đang chạy (toạ độ, thợ, `dispatch_offers` = số lời mời đã gửi, `live_offers`) + `workers` đã duyệt có vị trí (`is_online`, `is_busy`, `location_fresh`, `current_order_code`) |
| `GET /api/admin/dashboard/pending` | việc cần xử lý: hồ sơ cần duyệt, lệnh rút chờ duyệt (+ tổng tiền), khiếu nại, đơn đang tìm thợ / chờ quá 5 phút |
| `GET /api/admin/notifications?page&pageSize&unread=true` · `PATCH /:id/read` · `PATCH /read-all` | thông báo gửi cho tài khoản admin (VD "Hồ sơ thợ chờ duyệt" do app thợ tạo); trả thêm `unread` |
| `GET /api/admin/withdrawals?status=` · `POST /api/admin/withdrawals/:id/approve` · `.../reject` `{ note }` | [B] duyệt / từ chối lệnh rút tiền của thợ (từ chối thì hoàn tiền vào ví) |

Ghép cặp không có API cấu hình: thông số cố định trong code (`docs/MATCHING.md`).

Khác:
- "Doanh thu tháng này" và "Đơn hàng hôm nay" ở trang tổng quan tính theo giờ Việt Nam.
- Kiểm thử: `test/admin-dashboard.test.js` (10 ca).
