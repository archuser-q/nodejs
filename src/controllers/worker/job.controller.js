/*
TÓM TẮT FILE job.controller.js: lớp "nhận yêu cầu" của các API về đơn của app thợ (routes/worker/index.js giao xuống đây).
Mỗi hàm làm 3 việc: lấy id thợ từ token (req.user.id) + dữ liệu app gửi (req.params, req.query, req.body)
-> kiểm tra đầu vào bằng v.xxx (utils/validate.js), sai thì báo lỗi 400 -> gọi hàm cùng tên trong job.service.js và trả JSON về app.
Nghiệp vụ thật (điều kiện, đọc / sửa CSDL) nằm ở job.service.js; riêng chat dùng chung interaction.service.js của app khách.
*/
/** App thợ: lời mời nhận đơn, đơn của tôi, ảnh, báo giá phát sinh, chat. */
import * as jobs from '../../services/worker/job.service.js';
import * as chat from '../../services/customer/interaction.service.js';
import { AppError } from '../../utils/AppError.js';
import * as v from '../../utils/validate.js';

const body = (req) => req.body ?? {}; //dữ liệu app gửi lên (không gửi gì thì coi là {})
const orderId = (req) => v.id(req.params.id, 'Mã đơn'); //id đơn trong địa chỉ /orders/:id, phải là số nguyên dương

// ── Offer ───────────────────────────────────────────────────────────────────

export const currentOffer = async (req, res) => res.json(await jobs.currentOffer(req.user.id)); //lấy id thợ từ token (req.user.id) -> gọi hàm currentOffer trong job.service.js -> trả lời mời (hoặc null) về app

export const acceptOffer = async (req, res) => res.json(await jobs.acceptOffer(req.user.id, v.id(req.params.offerId, 'Lời mời'))); //lấy id thợ từ token + id lời mời trong địa chỉ (v.id kiểm tra phải là số nguyên dương) -> gọi acceptOffer trong job.service.js -> trả chi tiết việc về app

//Bỏ qua lời mời: POST /api/worker/offers/:offerId/reject -> rejectOffer trong job.service.js
export const rejectOffer = async (req, res) => {
  await jobs.rejectOffer(req.user.id, v.id(req.params.offerId, 'Lời mời')); //id thợ từ token + id lời mời (phải là số nguyên dương) -> gọi rejectOffer trong job.service.js
  res.json({ message: 'Đã bỏ qua đơn' }); //trả câu báo về app
};

// ── Đơn của tôi ─────────────────────────────────────────────────────────────

//Danh sách đơn (màn Công việc): GET /api/worker/orders?group=active|completed|cancelled&page=1 -> listJobs
export const list = async (req, res) => {
  const group = req.query.group ?? 'active'; //nhóm đơn trong địa chỉ (?group=...), không gửi thì lấy 'active' (Đang làm)
  if (!jobs.JOB_GROUPS[group]) throw new AppError(400, 'Nhóm đơn không hợp lệ'); //phòng hờ, demo không gặp: app chỉ gửi 3 giá trị đúng
  const p = v.paging(req.query); //đọc page, pageSize từ địa chỉ -> tính offset để lấy đúng trang
  res.json({ ...(await jobs.listJobs(req.user.id, group, p)), page: p.page, pageSize: p.pageSize }); //gọi listJobs trong job.service.js -> trả { items, total } kèm số trang về app
};

//Chi tiết đơn (màn Chi tiết việc): GET /api/worker/orders/:id -> jobDetail
export const detail = async (req, res) => res.json(await jobs.jobDetail(req.user.id, orderId(req))); //id thợ từ token + id đơn trong địa chỉ -> gọi jobDetail trong job.service.js -> trả chi tiết đơn

export const advance = async (req, res) => { //CHẠY KHI: thợ vuốt sang bước tiếp -> POST /api/worker/orders/:id/status
  const b = body(req); //dữ liệu app gửi lên: { status, safety_confirmed } //dữ liệu app gửi lên: { kind, urls }
  const status = v.oneOf(b.status, ['on_the_way', 'arrived', 'in_progress', 'completed'], 'trạng thái'); //kiểm tra bước mới phải là 1 trong 4 giá trị này, sai thì báo lỗi 400 (chống hack, không cần nhớ)
  // Bắt đầu sửa: app gửi safety_confirmed = true khi thợ đã tick đủ các mục an toàn điện
  res.json(await jobs.advanceStatus(req.user.id, orderId(req), status, b.safety_confirmed === true)); //gọi advanceStatus trong job.service.js (id thợ từ token, id đơn trong địa chỉ, bước mới, đã tick an toàn chưa) -> trả chi tiết đơn mới về app
};

//Huỷ đơn / huỷ nhận việc: POST /api/worker/orders/:id/cancel { reason } -> cancelJob. Lý do 3–500 ký tự
export const cancel = async (req, res) => {
  res.json(await jobs.cancelJob(req.user.id, orderId(req), v.text(body(req).reason, 'lý do huỷ', { min: 3, max: 500 }))); //kiểm tra lý do 3–500 ký tự (sai thì 400) -> gọi cancelJob trong job.service.js -> trả chi tiết đơn sau khi huỷ
};

//Thêm ảnh trước / sau: POST /api/worker/orders/:id/photos { kind: 'before'|'after', urls: [...] } -> addPhotos. Mỗi lần 1–6 ảnh
export const addPhotos = async (req, res) => {
  const b = body(req); //dữ liệu app gửi lên: { description, amount }
  const kind = v.oneOf(b.kind, ['before', 'after'], 'loại ảnh'); //loại ảnh phải là 'before' (trước khi sửa) hoặc 'after' (sau khi sửa)
  if (!Array.isArray(b.urls) || !b.urls.length || b.urls.length > 6) throw new AppError(400, 'Gửi từ 1 đến 6 ảnh mỗi lần'); //phòng hờ, demo không gặp: urls phải là danh sách 1–6 đường dẫn
  res.status(201).json(await jobs.addPhotos(req.user.id, orderId(req), kind, b.urls.map((u) => v.url(u)))); //kiểm tra từng đường dẫn ảnh (v.url) -> gọi addPhotos trong job.service.js -> trả chi tiết đơn, mã 201 (đã tạo)
};

//Xoá 1 ảnh: DELETE /api/worker/orders/:id/photos/:photoId -> deletePhoto
export const deletePhoto = async (req, res) => {
  res.json(await jobs.deletePhoto(req.user.id, orderId(req), v.id(req.params.photoId, 'Ảnh'))); //id ảnh trong địa chỉ -> gọi deletePhoto trong job.service.js -> trả chi tiết đơn
};

//Gửi báo giá phát sinh: POST /api/worker/orders/:id/extra-quotes { description, amount } -> createQuote
//Giới hạn nội dung 3–500 ký tự, số tiền 1.000đ–50 triệu (app kiểm tra giống vậy trong QuoteSheet.tsx)
export const createQuote = async (req, res) => {
  const b = body(req); //dữ liệu app gửi lên: { content, image_url }
  const description = v.text(b.description, 'nội dung phát sinh', { min: 3, max: 500 }); //nội dung 3–500 ký tự, sai thì 400
  const amount = v.int(b.amount, 'số tiền', { min: 1000, max: 50_000_000 }); //số tiền là số nguyên 1.000đ–50.000.000đ, sai thì 400
  res.status(201).json(await jobs.createQuote(req.user.id, orderId(req), description, amount)); //gọi createQuote trong job.service.js -> trả chi tiết đơn, mã 201
};

//Rút lại báo giá đang chờ: POST /api/worker/orders/:id/extra-quotes/:quoteId/cancel -> cancelQuote
export const cancelQuote = async (req, res) => {
  res.json(await jobs.cancelQuote(req.user.id, orderId(req), v.id(req.params.quoteId, 'Báo giá'))); //id báo giá trong địa chỉ -> gọi cancelQuote trong job.service.js -> trả chi tiết đơn
};

// ── Chat (dùng chung dịch vụ chat của app khách) ────────────────────────────

//gắn thêm is_mine vào mỗi tin: tin do chính thợ gửi thì true (app vẽ bên phải, màu xanh)
const mine = (userId) => (m) => ({ ...m, is_mine: Number(m.sender_id) === Number(userId) });

//Lấy tin nhắn của đơn (màn Chat): GET /api/worker/orders/:id/messages -> listMessages (interaction.service.js, ĐỌC messages)
export const listMessages = async (req, res) => {
  const beforeId = req.query.before_id ? v.id(req.query.before_id) : null; //phòng hờ, demo không gặp: lấy tin cũ hơn tin id này (ChatScreen.tsx gọi api.messages(orderId) không kèm beforeId)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50)); //số tin tối đa lấy 1 lần: mặc định 50, giới hạn 1–200
  const rows = await chat.listMessages(req.user.id, orderId(req), { beforeId, limit }); //gọi listMessages trong customer/interaction.service.js (kiểm tra thợ có thuộc đơn không, ĐỌC messages)
  res.json(rows.map(mine(req.user.id))); //gắn is_mine cho từng tin (hàm mine ở trên) rồi trả về app
};

//Gửi tin: POST /api/worker/orders/:id/messages { content, image_url } -> sendMessage (THÊM 1 dòng messages, báo khách). Phải có chữ hoặc ảnh
export const sendMessage = async (req, res) => {
  const b = body(req);
  const content = v.text(b.content, 'nội dung', { max: 1000, required: false }); //chữ tối đa 1000 ký tự, được để trống (nếu gửi ảnh)
  const imageUrl = b.image_url ? v.url(b.image_url, 'ảnh') : null; //có ảnh thì kiểm tra đường dẫn, không thì null
  if (!content && !imageUrl) throw new AppError(400, 'Vui lòng nhập nội dung hoặc chọn ảnh'); //không chữ cũng không ảnh -> 400
  const m = await chat.sendMessage(req.user.id, orderId(req), content, imageUrl); //gọi sendMessage trong interaction.service.js: THÊM 1 dòng messages + gửi 'message:new' cho cả khách và thợ + thông báo "Tin nhắn từ thợ" cho khách
  res.status(201).json(mine(req.user.id)(m)); //trả tin vừa gửi (is_mine = true), mã 201
};

//Đánh dấu đã đọc: POST /api/worker/orders/:id/messages/read -> markMessagesRead (SỬA messages.read_at cho tin của khách)
export const markMessagesRead = async (req, res) => res.json(await chat.markMessagesRead(req.user.id, orderId(req))); //gọi markMessagesRead trong interaction.service.js -> trả { updated: số tin vừa đánh dấu đã đọc }
