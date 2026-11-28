# THỢ NHANH — Backend (Node.js)

THỢ NHANH là nền tảng kết nối khách hàng với **thợ điện** (sửa chữa điện, lắp đặt thiết bị điện, đồ điện gia dụng, đi dây & tủ điện).
Một backend dùng chung cho 3 phần:

| Phần | Mã nguồn (repo ReactJS) | Đường dẫn API | Người phụ trách |
|---|---|---|---|
| Web quản trị | `dashboard/` | `/api/admin/...` (cookie) — `docs/ADMIN_API.md` | thành viên nhóm |
| App khách hàng | `thonhanh-customer-app/` | `/api/customer/...` (Bearer) — `docs/CUSTOMER_API.md` | thành viên nhóm |
| App thợ + **ghép cặp thợ – đơn** | `thonhanh-worker-app/` | `/api/worker/...` (Bearer) — `docs/WORKER_API.md`, `docs/MATCHING.md`, `docs/SO_TAY_BAO_VE.md` | thành viên B |

**Đọc code bắt đầu từ `docs/KIEN_TRUC.md`**: sơ đồ hệ thống, thư mục nào làm gì, một yêu cầu đi qua những file nào.

Công nghệ: Node.js 22 · Express 5 · PostgreSQL 16 + PostGIS · Socket.IO · node-pg-migrate (SQL thuần).

## Chạy

Cần Node 22 và PostgreSQL 16 có PostGIS (cài bằng Stack Builder đi kèm PostgreSQL trên Windows).

1. Tạo database tên `thonhanh` (pgAdmin → Databases → Create).
2. Trong thư mục backend:

```bash
copy .env.example .env        # Windows (macOS / Linux: cp); sửa mật khẩu trong DATABASE_URL
npm install
npm run db:reset              # XOÁ SẠCH CSDL trong .env, tạo lại bảng + dữ liệu demo
npm run dev                   # http://localhost:3000 — mở /api/health thấy {"status":"ok"} là chạy
```

Vòng ghép cặp chạy nền ngay trong API (log có `[dispatcher] bật, nhịp 2 giây`).

**Chạy CSDL bằng Docker (tuỳ chọn, thay cho bước 1):** máy có Docker Desktop thì trong thư mục backend chạy
`docker compose up -d` (PostGIS ở cổng 5433), sửa `.env`:
`DATABASE_URL=postgresql://thonhanh:thonhanh@localhost:5433/thonhanh`, rồi `npm run db:reset` và `npm run dev` như trên.
Cổng 5433 đã có PostgreSQL khác dùng thì chạy `DB_PORT=5434 docker compose up -d` và đổi cổng trong `.env`.
Tắt: `docker compose down` (dữ liệu vẫn giữ); xoá hẳn dữ liệu: `docker compose down -v`.

Điện thoại thật trong cùng Wi-Fi:
- app dùng `http://<IP LAN của máy>:3000` (app thợ tự lấy IP từ Expo, xem README của app thợ);
- đặt `PUBLIC_BASE_URL=http://<IP LAN>:3000` trong `.env` để đường dẫn ảnh đúng;
- trên Windows, mở cổng 3000 trong tường lửa cho mạng **Private**.

## Tài khoản demo

Mật khẩu chung: `12345678` (tài khoản thợ đăng ký mới cần mật khẩu ≥ 8 ký tự, có cả chữ và số).

| Tài khoản | Vai trò |
|---|---|
| `tho@thonhanh.vn` | thợ đã duyệt (Trần Minh Đức), có sẵn lịch sử 6 tuần: thu nhập, ví, đánh giá |
| `tho2@thonhanh.vn` | thợ đã duyệt thứ 2, dùng để demo 2 thợ tranh đơn |
| `tho.moi@thonhanh.vn` | thợ vừa gửi hồ sơ, đang chờ admin duyệt |
| `khach@thonhanh.vn` (SĐT `0912000001`) | khách hàng, có địa chỉ gần Hồ Gươm |
| `admin@thonhanh.vn` | quản trị |
| `tho.ao01..12@thonhanh.vn` | thợ ảo cho script bot |

Thanh toán: **chỉ MoMo / VNPay** (sandbox), không có tiền mặt. Khách trả xong thì 85 % vào ví thợ. Thợ gửi lệnh rút
về ngân hàng, lệnh chờ admin duyệt ở trang Tài chính của web quản trị.

## Script demo và kiểm thử

| Lệnh | Việc |
|---|---|
| `npm run bots` | 8 thợ ảo: bật nhận đơn, nhận / bỏ qua lời mời, di chuyển, chụp ảnh, hoàn thành (qua đúng API app thợ) |
| `npm run demo:customer -- order \| quote \| pay \| review \| cancel \| show \| rush` | khách giả lập qua đúng API app khách (xem đầu file `scripts/demo-customer.js`). `order --near tho@thonhanh.vn` đặt đơn ngay cạnh thợ demo; `rush --count 10` đặt 10 đơn cùng lúc |
| `npm test` | 35 bài kiểm thử tích hợp trên PostGIS thật (CSDL `thonhanh_test`, đổi bằng `TEST_DATABASE_URL`) |
| `npm run test:algo` | kiểm tra hàm điểm phù hợp (không cần CSDL) |

## Cấu trúc

```
src/
  server.js, app.js          khởi động HTTP + Socket.IO + vòng ghép cặp; Express gắn các router
  config/                    env.js (biến bắt buộc), db.js (pool, sql()), settings.js (tham số nghiệp vụ có mặc định)
  middlewares/  realtime/    xác thực cookie / Bearer, xử lý lỗi; Socket.IO (phòng user:<id>)
  routes/ → controllers/ → services/     mỗi tầng chia admin/, customer/, worker/
  services/
    admin/                   web quản trị: thợ, khách, đơn, danh mục, khiếu nại, tài chính, giám sát, báo cáo
    customer/                app khách: tài khoản, đặt đơn, chat, thanh toán, đánh giá, khiếu nại
    worker/                  app thợ (B): tài khoản, hồ sơ, đơn, ví, rút tiền
    matching/                ghép cặp (B): lọc ứng viên, 1 nhịp ghép + lời mời, vòng chạy nền
    shared/                  thông báo, email, push dùng chung
  algorithms/                thuật toán thuần, không đụng CSDL (B): scoring (điểm phù hợp)
  utils/                     AppError, JWT, transaction, kiểm tra dữ liệu vào, giờ VN
migrations/                  1 file schema CSDL (node-pg-migrate); đổi CSDL thì thêm file mới
scripts/                     seed demo, reset CSDL, thợ ảo, khách giả lập
test/                        kiểm thử (node:test)
docs/                        KIEN_TRUC (bản đồ code), CUSTOMER_API, WORKER_API, ADMIN_API, MATCHING, SO_TAY_BAO_VE,
                             TICH_HOP_THANH_VIEN_B, HUONG_DAN_GOOGLE_FACEBOOK
```

**Thành viên nhóm (và trợ lý AI) đọc `CLAUDE.md` trước khi sửa code**: phạm vi, những điều không được làm, quy ước code.

Trong file dùng chung của nhóm, mọi chỗ thành viên B sửa đều có đánh dấu `[B]`. Những gì đã bỏ / đã đổi: `docs/TICH_HOP_THANH_VIEN_B.md`.

## Gặp lỗi thường gặp

| Hiện tượng | Cách xử lý |
|---|---|
| `password authentication failed` / `database "thonhanh" does not exist` | sửa mật khẩu trong `DATABASE_URL` của `.env`; tạo database `thonhanh` trong pgAdmin |
| Mật khẩu PostgreSQL có ký tự `@ : / # ?` | trong `DATABASE_URL` viết dạng mã: `@` → `%40`, `:` → `%3A`, `/` → `%2F`, `#` → `%23`, `?` → `%3F` |
| Máy có 2 bản PostgreSQL (cổng 5432 đã bị bản cũ dùng) | bản 16 chạy cổng khác (VD 5433): sửa `localhost:5432` thành `localhost:5433` trong `DATABASE_URL` |
| `extension "postgis" is not available` | chưa cài PostGIS: mở Stack Builder của PostgreSQL → Spatial Extensions → PostGIS |
| Thợ bật nhận đơn nhưng không nhận được lời mời | app phải gửi vị trí (cũ hơn 10 phút thì không được ghép); thợ phải được duyệt, chọn đúng nhóm dịch vụ, cách khách ≤ 10 km |
| Đơn tự huỷ | không ai nhận trong 15 phút |
| Khách đặt đơn bị báo "chưa thanh toán đơn..." | khách phải trả đơn đã xong (MoMo / VNPay) rồi mới đặt đơn mới. Demo: `npm run demo:customer -- pay <mã đơn>` |
| Ảnh không hiện trên điện thoại | đặt `PUBLIC_BASE_URL=http://<IP LAN>:3000` rồi chạy lại API |
| Nút Google / Facebook trên app khách mờ | chưa đăng ký mã ứng dụng: làm theo `docs/HUONG_DAN_GOOGLE_FACEBOOK.md` |
| Muốn dữ liệu demo mới tinh | `npm run db:reset` |
