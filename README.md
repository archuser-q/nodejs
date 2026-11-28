# THỢ NHANH — Backend (Node.js)

THỢ NHANH là nền tảng kết nối khách hàng với **thợ điện** (sửa chữa điện, lắp đặt thiết bị điện, đồ điện gia dụng, đi dây & tủ điện).
Một backend dùng chung cho 3 phần:

| Phần | Mã nguồn (repo ReactJS) | Đường dẫn API | Người phụ trách |
|---|---|---|---|
| Web quản trị | `dashboard/` | `/api/admin/...` (cookie) — `docs/ADMIN_API.md` | thành viên nhóm |
| App khách hàng | `thonhanh-customer-app/` | `/api/customer/...` (Bearer) — `docs/CUSTOMER_API.md` | thành viên nhóm |
| App thợ + **ghép cặp thợ – đơn** | `thonhanh-worker-app/` | `/api/worker/...` (Bearer) — `docs/WORKER_API.md`, `docs/MATCHING.md`, `docs/SO_TAY_BAO_VE.md` | thành viên B |

**Đọc code bắt đầu từ `docs/KIEN_TRUC.md`**: sơ đồ hệ thống, thư mục nào làm gì, một yêu cầu đi qua những file nào.

Công nghệ: Node.js 22 · Express 5 · PostgreSQL 16 + PostGIS · Socket.IO · node-pg-migrate (SQL thuần) · Docker Compose.

## Chạy

Chỉ cần **Docker Desktop**. Không cần cài Node hay PostgreSQL, không cần file `.env`. Trong thư mục backend:

```bash
docker compose up -d --build     # lần đầu (2–3 phút): tạo CSDL, nạp dữ liệu demo, chạy backend
```

Mở http://localhost:3000/api/health thấy `{"status":"ok"}` là chạy. Vòng ghép cặp chạy nền ngay trong backend
(`docker compose logs -f api` thấy `[dispatcher] bật, nhịp 2 giây`).

**Các lần sau chỉ cần mở Docker Desktop**: backend và CSDL tự chạy lại. Các lệnh khác:

| Lệnh | Việc |
|---|---|
| `docker compose up -d --build` | chạy lại sau khi lấy code backend mới / sửa code backend |
| `docker compose logs -f api` | xem log backend |
| `docker compose down` | tắt (giữ dữ liệu) |
| `docker compose down -v` | tắt và **xoá dữ liệu**; lần bật sau tự nạp lại dữ liệu demo mới |

Điện thoại thật trong cùng Wi-Fi:
- app dùng `http://<IP LAN của máy>:3000` (app tự lấy IP từ Expo, xem README của app);
- muốn thấy ảnh: tạo file `.env` cạnh `docker-compose.yml` có dòng `PUBLIC_BASE_URL=http://<IP LAN>:3000` rồi `docker compose up -d`
  (các tuỳ chọn khác như email quên mật khẩu: xem `.env.example`);
- trên Windows, mở cổng 3000 trong tường lửa cho mạng **Private**.

Xem CSDL bằng pgAdmin: tạo server mới, host `localhost`, cổng `5434`, user / mật khẩu `thonhanh`.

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
| `docker compose exec api npm run bots` | 8 thợ ảo: bật nhận đơn, nhận / bỏ qua lời mời, di chuyển, chụp ảnh, hoàn thành (qua đúng API app thợ) |
| `docker compose exec api npm run demo:customer -- order \| quote \| pay \| review \| cancel \| show \| rush` | khách giả lập qua đúng API app khách (xem đầu file `scripts/demo-customer.js`). `order --near tho@thonhanh.vn` đặt đơn ngay cạnh thợ demo; `rush --count 10` đặt 10 đơn cùng lúc |
| `npm test` | 35 bài kiểm thử tích hợp trên PostGIS thật, dành cho người sửa backend (cần Node 22; CSDL `thonhanh_test`, đổi bằng `TEST_DATABASE_URL`) |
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
scripts/                     khởi động trong Docker, seed demo, reset CSDL, thợ ảo, khách giả lập
test/                        kiểm thử (node:test)
docs/                        KIEN_TRUC (bản đồ code), CUSTOMER_API, WORKER_API, ADMIN_API, MATCHING, SO_TAY_BAO_VE,
                             TICH_HOP_THANH_VIEN_B, HUONG_DAN_GOOGLE_FACEBOOK
```

**Thành viên nhóm (và trợ lý AI) đọc `CLAUDE.md` trước khi sửa code**: phạm vi, những điều không được làm, quy ước code.

Trong file dùng chung của nhóm, mọi chỗ thành viên B sửa đều có đánh dấu `[B]`. Những gì đã bỏ / đã đổi: `docs/TICH_HOP_THANH_VIEN_B.md`.

## Gặp lỗi thường gặp

| Hiện tượng | Cách xử lý |
|---|---|
| `error during connect` / `cannot find the file specified` khi gõ lệnh `docker` | Docker Desktop chưa bật: mở Docker Desktop, chờ *Engine running* |
| `port is already allocated` | cổng đang bị chương trình khác dùng (VD backend chạy bằng `npm run dev` còn mở, hoặc PostgreSQL cài sẵn): tắt chương trình đó, hoặc đổi cổng bằng `API_PORT=3001` / `DB_PORT=5435` trong `.env` |
| Thợ bật nhận đơn nhưng không nhận được lời mời | app phải gửi vị trí (cũ hơn 10 phút thì không được ghép); thợ phải được duyệt, chọn đúng nhóm dịch vụ, cách khách ≤ 10 km |
| Đơn tự huỷ | không ai nhận trong 15 phút |
| Khách đặt đơn bị báo "chưa thanh toán đơn..." | khách phải trả đơn đã xong (MoMo / VNPay) rồi mới đặt đơn mới. Demo: `docker compose exec api npm run demo:customer -- pay <mã đơn>` |
| Ảnh không hiện trên điện thoại | đặt `PUBLIC_BASE_URL=http://<IP LAN>:3000` trong `.env` rồi `docker compose up -d` |
| Nút Google / Facebook trên app khách mờ | chưa đăng ký mã ứng dụng: làm theo `docs/HUONG_DAN_GOOGLE_FACEBOOK.md` |
| Muốn dữ liệu demo mới tinh | `docker compose down -v` rồi `docker compose up -d` |
