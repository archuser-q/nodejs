# Thuật toán ghép cặp thợ – đơn  [B]

Hệ thống có **1 cách ghép duy nhất**, thông số **cố định trong code** (không có trang cấu hình):
cứ mỗi 2 giây, xét các đơn đang chờ thợ **theo thứ tự đặt** (đặt trước xét trước); mỗi đơn mời **thợ có "điểm phù hợp"
cao nhất còn rảnh**.

```
khách đặt đơn (status 'matching') ──> mỗi 2 giây: Lọc -> Chấm điểm -> Chọn thợ (đơn đặt trước xét trước)
        ^                                                        │
        │                                          gửi lời mời cho 1 thợ / đơn, chờ 60 giây
        │                                                        v
        └── thợ Bỏ qua / hết 60 giây (không mời lại thợ đó) ── thợ Nhận -> đơn 'accepted'
chờ quá 15 phút mà chưa ai nhận -> hệ thống huỷ đơn, báo khách
```

**Hàng đợi** chính là các đơn `status = 'matching'` chưa có thợ và không còn lời mời nào đang chờ trả lời.
Không có bảng hàng đợi riêng.

## 1. Vị trí thợ

- Khi thợ **đang bật nhận đơn** hoặc **đang làm đơn**, app thợ cứ 15 giây gửi GPS 1 lần
  (`hooks/useLocation.ts` → `PATCH /api/worker/location`).
- Máy chủ chỉ giữ **vị trí mới nhất**: `workers.current_location`, `workers.location_updated_at`.
- Vị trí cũ hơn 10 phút (`LOCATION_MAX_AGE_MINUTES`) thì không được ghép.
- Địa chỉ khách lấy từ sổ địa chỉ lúc đặt, chép vào `orders.location`.

## 2. Bước 1 — Lọc

`services/matching/candidate.js`: **1 câu SQL** (PostGIS). Thợ được xét cho 1 đơn khi:

| Điều kiện | Cột / bảng |
|---|---|
| Hồ sơ đã duyệt, tài khoản hoạt động | `workers.verification_status = 'approved'`, `users.status = 'active'` |
| Làm đúng nhóm dịch vụ của đơn | `worker_skills` |
| Đang bật nhận đơn | `workers.is_online` |
| Không bận (không có đơn đã nhận mà chưa xong) | `BUSY_SQL` trong `services/worker/state.js`, tính từ `orders` |
| Cách nhà khách ≤ 10 km | `ST_DWithin` (dùng chỉ mục GiST) |
| Vị trí còn mới (≤ 10 phút) | `location_updated_at` |
| Không đang giữ lời mời khác, chưa từng được mời đơn này | `order_offers` |

Câu SQL trả luôn các số liệu để chấm điểm: khoảng cách, số sao, số đơn đã hoàn thành cùng nhóm dịch vụ, số đơn hôm nay
và số lời mời
30 ngày gần nhất chia 3 loại: **giữ** (nhận và không tự huỷ), **tự huỷ** (nhận rồi huỷ), **bỏ lỡ** (bỏ qua / hết giờ).

## 3. Bước 2 — Chấm điểm phù hợp

`algorithms/scoring.js` (thuần, không đụng CSDL). Mỗi cặp thợ – đơn có điểm **S trong khoảng [0, 1]**:

```
S = 0,35·Khoảng cách + 0,30·Tin cậy + 0,15·Kinh nghiệm + 0,10·Nhận đơn + 0,10·Đơn hôm nay
```

| Tiêu chí | Công thức (mỗi tiêu chí về [0, 1]) |
|---|---|
| Khoảng cách | `1 − d / 10 km` |
| Tin cậy | `0,6 · R̄ / 5 + 0,4 · Làm trọn` |
| Kinh nghiệm | `min(số đơn đã hoàn thành cùng nhóm dịch vụ, 20) / 20` |
| Nhận đơn | `(nhận + 3) / (nhận + bỏ lỡ + 3)`, nhận = giữ + tự huỷ |
| Đơn hôm nay | `1 − min(số đơn hôm nay, 5) / 5` |

với `R̄ = (5 × 4 + tổng số sao) / (5 + số lượt)` và `Làm trọn = (giữ + 3) / (giữ + tự huỷ + 3)`, các số lời mời tính
trong 30 ngày gần nhất.

- **Điểm tin cậy** gộp 2 thứ: khách chấm thợ bao nhiêu sao (60 %) và thợ có giữ lời sau khi nhận đơn không (40 %).
  Điểm này **chỉ dùng trong backend để xếp thợ**, app thợ không hiển thị (giống các app gọi xe / gọi thợ thật).
  App thợ chỉ hiện số sao, số đơn hoàn thành và tỷ lệ huỷ đơn (số thật, 30 ngày).
- **Kinh nghiệm lấy từ dữ liệu hệ thống, không lấy số năm thợ tự khai.** Số năm tự khai ai cũng sửa được; số đơn đã làm
  xong do hệ thống ghi nên không khai khống được. Đếm theo **đúng nhóm dịch vụ** của đơn (thợ làm 30 đơn sửa điện chưa chắc
  giỏi đi dây tủ điện), giống TaskRabbit cho khách xem "số việc thợ đã làm trong đúng hạng mục". Làm đủ 20 đơn cùng nhóm là
  đủ điểm, để thợ cũ không giữ lợi thế mãi. Số năm tự khai vẫn hiện cho khách như phần tự giới thiệu.
- **Làm mượt số sao:** coi như thợ nào cũng có sẵn 5 lượt đánh giá 4 sao. Thợ mới 1 lượt 5★ → 4,17★, không vượt
  thợ cũ 100 lượt trung bình 4,8★ (→ 4,76★). Thợ chưa có đánh giá tính như 4★.
- **Làm mượt tỷ lệ:** cộng 3 lần "ảo" vào cả Làm trọn lẫn Nhận đơn; thợ mới bỏ lỡ hay huỷ 1 lần còn 0,75 chứ không về 0.
- Lời mời `accepted` = giữ, `cancelled` = tự huỷ, `rejected` / `expired` = bỏ lỡ.
- **Xếp hạng:** điểm giảm dần; bằng điểm thì thợ gần hơn đứng trước, rồi id nhỏ hơn. Mỗi thợ có `rank` (1 = cao nhất).

**Ví dụ** (cũng là bài kiểm thử trong `test/algorithms.test.js`): thợ cách 2 km, 4,8★ / 25 lượt, đã làm xong 10 đơn cùng
nhóm (Kinh nghiệm `10 / 20 = 0,5`), 30 ngày qua nhận 5 lời mời (4 làm trọn, 1 tự huỷ) và bỏ lỡ 2, hôm nay đã làm 1 đơn.

- Sao làm mượt `(20 + 25 × 4,8) / 30 = 4,667` → `0,933`; Làm trọn `(4 + 3) / (5 + 3) = 0,875`
- Tin cậy `0,6 × 0,933 + 0,4 × 0,875 = 0,91`; Nhận đơn `(5 + 3) / (7 + 3) = 0,8`
- `S = 0,35·0,8 + 0,30·0,91 + 0,15·0,5 + 0,10·0,8 + 0,10·0,8 = 0,788`

## 4. Bước 3 — Chọn thợ: đơn đặt trước xét trước

`runRound` trong `services/matching/dispatch.service.js`:

1. Lấy các đơn đang chờ, **đơn đặt trước đứng trước** (`ORDER BY o.id`).
2. Từng đơn: Lọc + Chấm điểm, rồi mời **thợ điểm cao nhất chưa được mời trong nhịp này** (mỗi thợ chỉ giữ 1 lời mời).
3. Đơn chưa có thợ thì xét lại ở nhịp sau.

Ví dụ: K1 đặt trước K2, cả hai cùng hợp T1 nhất → K1 được mời T1, K2 được mời thợ cao điểm tiếp theo (T2).

**Vì sao đơn đặt trước được chọn trước?** Công bằng với khách (ai đặt trước được phục vụ trước) và dễ kiểm tra.
Hai đơn cùng tranh một thợ trong cùng 2 giây là ít gặp ở quy mô đồ án.
**Hướng phát triển:** khi lượng đơn lớn, gom các đơn trong một nhịp và chia bằng thuật toán Hungarian (bài toán phân công)
để tổng điểm phù hợp của cả nhóm đơn cao nhất.

## 5. Vòng đời lời mời (`order_offers.status`)

| Trạng thái | Nghĩa | Tính vào |
|---|---|---|
| `offered` | đang chờ thợ trả lời (tối đa 60 giây) | – |
| `accepted` | thợ nhận | giữ |
| `rejected` | thợ bấm Bỏ qua | bỏ lỡ |
| `expired` | hết 60 giây không trả lời | bỏ lỡ |
| `closed` | hệ thống đóng: đơn đã có thợ / bị huỷ / thợ tắt nhận đơn | không tính |
| `cancelled` | thợ đã nhận rồi tự huỷ (lý do ở `cancel_reason`) | tự huỷ |

- Hai thợ không thể cùng nhận 1 đơn: `acceptOffer` khoá dòng đơn (`FOR UPDATE`), ai bấm trước người đó được.
- Thợ huỷ khi **chưa tới nơi** → đơn quay lại `matching`, có thêm 15 phút chờ, không mời lại thợ đó.
  Huỷ khi **đã tới nơi** → đơn huỷ luôn.

## 6. Vòng chạy nền

`services/matching/dispatcher.js`: chạy trong tiến trình API, nhịp sau chỉ bắt đầu khi nhịp trước xong.
Mỗi nhịp 2 giây:

1. `expireOffers` — lời mời quá 60 giây → `expired`
2. `runRound` — Lọc → Chấm điểm → chọn thợ (đơn đặt trước xét trước) → gửi lời mời (`offer:new` qua Socket.IO + thông báo)
3. `cancelOverdue` — đơn chờ quá 15 phút (tính từ lần gần nhất chuyển sang `matching`) → huỷ, báo khách

## 7. Thông số (sửa trong code)

| Thông số | Giá trị | File |
|---|---|---|
| 5 trọng số | 0,35 / 0,30 / 0,15 / 0,10 / 0,10 | `algorithms/scoring.js` (`WEIGHTS`) |
| Tỷ lệ sao / làm trọn trong Tin cậy | 0,6 / 0,4 | `algorithms/scoring.js` (`TRUST_STARS_PART`) |
| Số đơn cùng nhóm để đủ điểm Kinh nghiệm | 20 | `algorithms/scoring.js` (`MAX_EXPERIENCE_JOBS`) |
| Bán kính tìm thợ | 10 km | `algorithms/scoring.js` (`RADIUS_KM`) |
| Thời gian thợ trả lời | 60 giây | `services/matching/dispatch.service.js` (`OFFER_SECONDS`) |
| Chờ thợ tối đa | 15 phút | `services/matching/dispatch.service.js` (`MAX_WAIT_MINUTES`) |
| Nhịp chạy | 2 giây | `.env` `DISPATCHER_TICK_SECONDS` |

## 8. Bản đồ code

| Việc | File |
|---|---|
| Lọc (PostGIS) | `src/services/matching/candidate.js` |
| Điểm phù hợp | `src/algorithms/scoring.js` |
| Chọn thợ (1 nhịp ghép), gửi / nhận / bỏ qua lời mời, huỷ quá hạn | `src/services/matching/dispatch.service.js` |
| Vòng chạy nền | `src/services/matching/dispatcher.js` |
| Thợ bận, phí nền tảng | `src/services/worker/state.js` |
| Kiểm thử | `test/algorithms.test.js` (hàm điểm), `test/worker-flow.test.js` (luồng ghép thật, đơn đặt trước xét trước) |
