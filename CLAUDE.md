# Ghi chú cho thành viên nhóm (và trợ lý AI) khi làm việc trên THỢ NHANH

> Đọc file này **trước khi sửa code**. Claude Code thường tự đọc file `CLAUDE.md` ở thư mục gốc repo. Với công cụ khác, hãy bảo trợ lý đọc file này trước.
> Repo ReactJS (app khách, app thợ, web quản trị) có `README.md` riêng ở thư mục gốc; khi làm ở đó vẫn tuân theo các quy tắc ở đây.
> **Bản đồ code (thư mục nào làm gì, tính năng nào ở file nào): `docs/KIEN_TRUC.md`.** Những gì thành viên B đã bỏ / đã đổi: `docs/TICH_HOP_THANH_VIEN_B.md`. Sổ tay bảo vệ phần B: `docs/SO_TAY_BAO_VE.md`.

## 1. Bối cảnh

THỢ NHANH là nền tảng kết nối khách hàng với **thợ điện**. Nhóm có 3 phần, dùng **chung 1 backend** (repo này) và 1 CSDL PostgreSQL/PostGIS:

| Phần | API | Người phụ trách | Tài liệu |
|---|---|---|---|
| Web quản trị (React, `ReactJS/dashboard`) | `/api/admin/...` (cookie) | thành viên nhóm | `docs/ADMIN_API.md` |
| App khách hàng (React Native, `ReactJS/thonhanh-customer-app`) | `/api/customer/...` (Bearer) | thành viên nhóm | `docs/CUSTOMER_API.md` |
| App thợ (React Native, `ReactJS/thonhanh-worker-app`) + **thuật toán ghép cặp** | `/api/worker/...` (Bearer) | **thành viên B** | `docs/WORKER_API.md`, `docs/MATCHING.md` |

Đã chốt:
- **Phạm vi chỉ gồm dịch vụ của thợ điện.** Danh mục là 4 nhóm chuyên môn: Sửa chữa điện · Lắp đặt thiết bị điện · Đồ điện gia dụng · Đi dây & tủ điện. Không thêm Nước, Điện lạnh, Khoá, Sơn...
- **Ghép cặp chỉ có 1 cách, thông số cố định trong code:** mỗi nhịp 2 giây xét các đơn đang chờ theo thứ tự đặt (đặt trước xét trước); mỗi đơn mời thợ có "điểm phù hợp" cao nhất còn rảnh, điểm gồm 5 tiêu chí (Khoảng cách, Tin cậy, Kinh nghiệm, Nhận đơn, Đơn hôm nay). Không có trang cấu hình.
- **Điểm tin cậy chỉ dùng trong backend** (0,6 × sao làm mượt + 0,4 × tỷ lệ làm trọn đơn), app thợ không hiển thị.
- **Không đặt lịch hẹn:** đơn nào cũng là gọi thợ ngay.
- **Báo giá phát sinh chỉ lúc "Đã đến", trước khi sửa**; còn báo giá chờ khách thì chưa bắt đầu sửa được; mỗi đơn tối đa 1 báo giá được đồng ý.
- **Bắt đầu sửa phải tick đủ 4 mục an toàn điện** (`safety_confirmed`, lưu `orders.safety_checked_at`).
- App thợ đăng nhập bằng email + mật khẩu (có quên mật khẩu); app khách thêm Google / Facebook. Không dùng SMS OTP. Backend + CSDL chạy bằng Docker (`docker compose up -d --build`, 1 lệnh); app chạy bằng Expo.
- **Không nhận tiền mặt.** Khách trả qua MoMo / VNPay (sandbox) trên app khách; trả xong thì 85% vào ví thợ, thợ rút về ngân hàng (admin duyệt). Không có nạp ví, ví thợ không âm. Khách còn đơn đã xong mà chưa trả thì chưa đặt được đơn mới.
- **Số năm kinh nghiệm thợ tự khai** (`workers.experience_years`, 1 con số chung) chỉ để khách / admin tham khảo. Tiêu chí Kinh nghiệm khi ghép đơn dùng **số đơn đã hoàn thành cùng nhóm dịch vụ** (hệ thống tự ghi, không khai khống được).
- **Mã đơn ngắn:** `TN` + số thứ tự, ít nhất 5 chữ số (VD `TN00166`).
- **Thợ chưa được duyệt vẫn vào được app** nhưng không bật nhận đơn được. Admin từ chối / bỏ duyệt thì thợ bị tắt nhận đơn ngay.
- **Hồ sơ thợ gồm 3 ảnh bắt buộc** (CCCD mặt trước, mặt sau, ảnh chân dung) **+ chứng chỉ không bắt buộc** (tối đa 5). Chưa duyệt: gửi lại là thay ảnh cũ. Đã duyệt: gửi ảnh mới thì ảnh cũ vẫn dùng tới khi admin duyệt ảnh mới (duyệt xong ảnh cũ tự xoá).
- **Mật khẩu tài khoản thợ:** 8–72 ký tự, có cả chữ và số, chặn mật khẩu quá phổ biến (`password()` trong `src/utils/validate.js`).

## 2. Những điều KHÔNG được làm

1. **Không sửa phần của thành viên B** khi chưa trao đổi:
   - các thư mục `src/algorithms/`, `src/services/matching/`, `src/services/worker/`, `src/controllers/worker/`, `src/routes/worker/`;
   - các file `src/routes/upload.routes.js`, `src/routes/admin/withdrawal.routes.js`;
   - các đoạn có đánh dấu `[B]` trong file chung.

   Nếu thấy cần đổi, ghi vào mô tả Pull Request mục "Đề nghị gửi B" để B sửa.
2. **Không đổi API app thợ** (`/api/worker`, xem `docs/WORKER_API.md`) và các sự kiện Socket.IO (`offer:new`, `offer:closed`, `order:updated`, `message:new`, `notification:new`, `worker:location`).
3. **Không gửi lời mời (offer) cho thợ trực tiếp, không ghi thẳng vào `order_offers`.** Đơn mới chỉ cần lưu với `status = 'matching'`; vòng ghép chạy nền (`src/services/matching/`) lo phần còn lại.
4. **Không tự cộng/trừ ví thợ.** Mọi thanh toán thành công phải đi qua `settlePayment()` (`src/services/customer/interaction.service.js`). Hàm này gọi `recordPaidOrder()` để cộng phần thực nhận (tổng tiền − 15 %) vào ví thợ, có chống ghi trùng. Không sửa trực tiếp `workers.wallet_balance` hay `worker_transactions`. Không thêm lại phương thức `cash`.
5. **Huỷ đơn phải theo mẫu có sẵn** (xem `cancelOrder` của khách và của admin):
   - đóng lời mời đang chờ bằng `closeOrderOffers(db, orderId)` (`src/services/matching/dispatch.service.js`);
   - sau khi COMMIT: báo `offer:closed` cho thợ, `emitOrderUpdated`, `notify()`.

   "Thợ đang bận" không lưu thành cột (tính từ đơn đang làm), nên không cần cập nhật gì cho thợ.
6. **CSDL nằm trong 1 file `migrations/1792500000000_init-schema.sql`.** Từ nay **không sửa file đó**. Muốn đổi CSDL thì tạo migration mới: `npm run migrate:create -- ten-thay-doi`, viết SQL có cả phần `-- Down Migration`. Không đổi tên hay xoá cột mà app thợ đang dùng.
7. **Không thêm danh mục ngoài nghề điện** vào dữ liệu mẫu hay giao diện.
8. **Git:** không `push --force`, không `git reset` trên `main` hay nhánh chung. Làm trên nhánh riêng rồi mở Pull Request.
9. Không đưa `.env`, `node_modules`, `media/` hay file cá nhân (CV, ảnh giấy tờ thật) lên git.

## 3. Quy ước code của backend

- Node.js 22, **Express 5** (lỗi trong hàm async tự chuyển tới `ErrorHandler`, không cần try/catch chỉ để `next(err)`), ES module (`import`/`export`).
- **SQL thuần** bằng `pg`:
  - dùng `sql(db, text, params)` hoặc `q(text, params)` trong `src/config/db.js`;
  - hai hàm này trả BIGINT/NUMERIC về `number`. `query()` cũ trả chuỗi, chỉ dashboard cũ dùng;
  - luôn dùng tham số `$1, $2...`, không ghép chuỗi SQL từ dữ liệu người dùng.
- **Chia tầng:** `routes` (khai báo đường dẫn) → `controllers` (kiểm tra dữ liệu vào, không có SQL) → `services` (nghiệp vụ + SQL) → `algorithms` (tính toán thuần, không đụng CSDL). Tham số nghiệp vụ có mặc định đọc từ `src/config/settings.js`; thông số thuật toán ghép cặp nằm trong `src/algorithms/scoring.js` và `src/services/matching/dispatch.service.js`.
- **Transaction:** dùng `withTransaction(fn)` (`services/customer/common.js`) hoặc `transaction((db, after) => ...)` (`utils/tx.js`). Việc cần làm *sau khi COMMIT* (thông báo, emit) đặt trong `after(...)`.
- **Lỗi:** `throw new AppError(status, 'Thông báo tiếng Việt')`. Client nhận `{ "message": "..." }` và hiển thị thẳng cho người dùng, nên viết câu tiếng Việt dễ hiểu.
- **Danh sách** trả `{ items, total, page, pageSize }`, query `?page=&pageSize=`.
- **Thời gian:** cột `TIMESTAMPTZ`, API trả ISO 8601 (UTC). App tự đổi sang giờ Việt Nam. Tính "hôm nay / tuần này" theo giờ VN (`Asia/Ho_Chi_Minh`).
- **Tiền** là số nguyên VND. **Toạ độ** là `GEOGRAPHY(POINT, 4326)`; tìm quanh một điểm thì dùng `ST_DWithin` để tận dụng chỉ mục GiST.
- **Xác thực:** admin dùng cookie (`requireAdmin`); app khách và app thợ dùng `Authorization: Bearer <JWT>` (`requireCustomer`, `requireWorker`).
- **Realtime / thông báo:**
  - `emitToUser(userId, event, payload)` (phòng `user:<id>`, `src/realtime/socket.js`);
  - `notify(userId, { title, body, type, data })` (`src/services/shared/notify.service.js`) lưu bảng `notifications`, đẩy `notification:new` và push;
  - `emitOrderUpdated(order)` báo cho cả khách lẫn thợ của đơn.
- **Ảnh:** client tải lên `POST /api/uploads` (multipart, trường `file`, cần đăng nhập) rồi gửi URL nhận được.
- Chú thích trong code và tên thông báo viết tiếng Việt.

## 4. Chạy, dữ liệu mẫu, kiểm thử

```bash
docker compose up -d --build   # CSDL + backend, lần đầu tự nạp dữ liệu demo -> http://localhost:3000/api/health
docker compose down -v         # xoá dữ liệu; bật lại thì có dữ liệu demo mới
```

- Tài khoản demo (mật khẩu `12345678`): `admin@thonhanh.vn`, `khach@thonhanh.vn` (SĐT 0912000001), `tho@thonhanh.vn`, `tho2@thonhanh.vn`, `tho.moi@thonhanh.vn` (chờ duyệt), `tho.ao01..12@thonhanh.vn` (thợ ảo).
- **Không có app thợ trong tay** mà muốn có thợ nhận đơn: `docker compose exec api npm run bots` (thợ ảo tự nhận và làm đơn). Hoặc chạy app thợ (`ReactJS/thonhanh-worker-app`).
- Đóng vai khách qua đúng API app khách: `docker compose exec api npm run demo:customer -- order` (các lệnh khác ghi ở đầu file `scripts/demo-customer.js`).
- **Kiểm thử bắt buộc trước khi mở PR:** `npm test` (35 bài, cần PostgreSQL + PostGIS ở máy; CSDL test `thonhanh_test`, đổi bằng `TEST_DATABASE_URL`). Tất cả phải đạt.

## 5. Tình trạng các việc

### Backend chung + app khách hàng

- [x] Chỉ danh mục nghề điện; dữ liệu mẫu chuẩn là `scripts/seed-demo.js` (Docker tự nạp khi CSDL còn trống).
- [x] Khách không chọn cách ghép, không đặt lịch hẹn (app khách đã bỏ ô chọn giờ).
- [x] Ảnh tình trạng khi đặt đơn (`image_urls`).
- [x] Tài khoản khách: Google/Facebook, quên / đổi mật khẩu, đăng ký thiết bị nhận push; mật khẩu dùng chung `password()`.
- [x] App khách: chat có ảnh, báo giá có trạng thái `'cancelled'`, bỏ "Tiền mặt", bị chặn vì đơn chưa trả thì đưa tới đơn đó.
- [x] `getOrderDetail` không ghi CSDL khi xem.
- [x] Thông báo lỗi của các service là tiếng Việt. Riêng 5 câu tiếng Anh chung trong `middlewares/ErrorHandler.js` ("Already exists"...) được 2 app tự dịch (`src/api/client.ts`), nên giữ nguyên để không lệch với app.
- [ ] **Bảo hành** hiện là khiếu nại loại `warranty` do khách gửi trong thời hạn, admin xử lý ở trang Khiếu nại. Chưa có bước "admin duyệt → tạo đơn bảo hành 0đ giao lại thợ cũ" (hướng phát triển).

### Web quản trị

- [x] Duyệt hồ sơ thợ theo từng ảnh, xếp theo `submitted_at`, lý do từ chối theo từng ảnh.
- [x] Rút tiền thành công ngay (giả lập chuyển khoản, không cần admin duyệt); web admin xem lịch sử ở `/api/admin/withdrawals`.
- [x] Bản đồ giám sát, chuông việc cần xử lý, chi tiết đơn (ảnh trước / sau, lịch sử lời mời).
- [x] Không có trang Ghép cặp (thông số cố định trong code).

### Rút gọn 17–19/11 (thành viên B, theo góp ý giảng viên)

- [x] Bỏ: hạng thợ, điểm tin cậy hiện trên app (chỉ còn trong backend), nhiều chế độ ghép, trang cấu hình + tab Thử nghiệm, bảng hàng đợi `order_dispatches`, đặt lịch hẹn, bán kính riêng của thợ, vết di chuyển, báo cáo sự cố của thợ, trung tâm trợ giúp, khiếu nại đánh giá, bảng giá vật tư, Hungarian và phần thực nghiệm (thay bằng chọn thợ theo thứ tự đặt), bảng `worker_bank_accounts` (gộp vào `workers`), Docker cho backend (chỉ giữ Docker cho CSDL); app thợ bỏ Google / Facebook, push, bản web.
- [x] Giữ nguyên giao diện app thợ bản gốc (Hoàn thiện hồ sơ, an toàn điện, quên mật khẩu, chứng chỉ, nhận đơn mới khi xong việc này), bỏ các dòng chú thích dài.
- [x] Chi tiết từng mục và API đã đổi: `docs/TICH_HOP_THANH_VIEN_B.md`.

## 6. Trước khi mở Pull Request

- [ ] `npm test` đạt hết.
- [ ] `docker compose down -v` rồi `docker compose up -d --build` chạy được; `docker compose logs api` có `Migrations complete!` và `[dispatcher] bật`.
- [ ] App thợ vẫn chạy: đăng nhập `tho@thonhanh.vn`, bật nhận đơn, `docker compose exec api npm run demo:customer -- order --near tho@thonhanh.vn`, nhận đơn được.
- [ ] Không có `.env`, `node_modules`, `media/`, file cá nhân trong commit.
- [ ] Mô tả PR ghi: đã làm mục nào ở phần 5, có đụng file chung nào không, có "Đề nghị gửi B" không.
