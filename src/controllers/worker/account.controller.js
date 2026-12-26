/*
TÓM TẮT FILE account.controller.js: chứa các controller về tài khoản thợ (đăng ký, đăng nhập, hồ sơ, giấy tờ, ngân hàng, nhận đơn, thông báo).
Hàm nào cũng cùng khuôn: nhận dữ liệu từ app -> kiểm tra dữ liệu xem có hợp lệ -> giao cho service, rồi nhận kết quả từ service gửi về app.
Chỉ cần hiểu kỹ hàm register (Đăng ký). Các hàm khác đọc dòng chú thích để biết dùng cho chức năng nào.
*/
/** App thợ: đăng nhập, hồ sơ, giấy tờ, ngân hàng, bật/tắt nhận đơn, vị trí, trang chủ, danh mục, thông báo. */
import * as auth from '../../services/worker/auth.service.js'; //auth = file services/worker/auth.service.js (auth.register ở hàm register bên dưới là hàm trong file đó)
import * as profile from '../../services/worker/profile.service.js';
import * as jobs from '../../services/worker/job.service.js';
import * as catalog from '../../services/customer/account.service.js';
import * as customerAuth from '../../services/customer/auth.service.js';
import * as notifyService from '../../services/shared/notify.service.js';
import { AppError } from '../../utils/AppError.js';
import * as v from '../../utils/validate.js';

const body = (req) => req.body ?? {}; //lấy dữ liệu app gửi lên (req.body); app không gửi gì thì coi như rỗng. Hàm nào cũng dùng

// ── Đăng nhập ───────────────────────────────────────────────────────────────

// ===== ĐĂNG KÝ (RegisterScreen): hàm mẫu, mọi hàm khác cùng khuôn =====
export const register = async (req, res) => { //req = yêu cầu app gửi lên, res = câu trả lời gửi về app
  const b = body(req); //1. NHẬN dữ liệu từ app (họ tên, email, mật khẩu)
  const result = await auth.register({ //3. GIAO cho service (auth.register) và chờ, service xong thì NHẬN kết quả vào result (token + thông tin thợ)
    fullName: v.text(b.full_name, 'họ tên', { min: 2, max: 100 }), //2. DÒNG NÀY VÀ HAI DÒNG DƯỚI: KIỂM TRA (chạy trước khi giao): họ tên 2–100 ký tự
    email: v.email(b.email), //email đúng dạng
    password: v.password(b.password), //mật khẩu ít nhất 8 ký tự, có cả chữ và số. Sai ô nào thì báo lỗi về app luôn, không giao cho service
  });
  res.status(201).json(result); //4. GỬI kết quả về app (201 = tạo mới thành công)
};

export const login = async (req, res) => { //Đăng nhập (LoginScreen)
  const b = body(req); //dữ liệu app gửi lên: { identifier, password } (LoginScreen gửi identifier = ô Email / số điện thoại)
  const identifier = String(b.identifier ?? b.email ?? b.phone ?? '').trim(); //lấy email / SĐT người dùng nhập, bỏ khoảng trắng 2 đầu (email, phone là phòng hờ, app thợ luôn gửi identifier)
  if (!identifier || !b.password) throw new AppError(400, 'Vui lòng nhập email/số điện thoại và mật khẩu'); //throw new AppError = báo lỗi về app, dừng hàm luôn
  res.json(await auth.login(identifier, String(b.password))); //gọi login trong worker/auth.service.js (có @ thì tìm theo email, không thì theo SĐT, so mật khẩu) -> trả token + thông tin thợ
};

// Quên mật khẩu: mã 6 số gửi qua email (dùng chung với app khách, chỉ gửi cho tài khoản thợ)
export const forgotPassword = async (req, res) => { //Quên mật khẩu bước 1: gửi mã về email
  res.json(await customerAuth.forgotPassword(v.email(body(req).email), 'worker')); //kiểm tra email đúng dạng -> gọi forgotPassword trong customer/auth.service.js với 'worker' = chỉ gửi mã nếu email là tài khoản thợ; email không có cũng trả cùng 1 câu (không lộ email có tồn tại hay không)
};

export const resetPassword = async (req, res) => { //Quên mật khẩu bước 2: nhập mã + mật khẩu mới
  const b = body(req); //dữ liệu app gửi lên: { email, code, new_password }
  if (!/^\d{6}$/.test(String(b.code ?? ''))) throw new AppError(400, 'Mã xác nhận gồm 6 chữ số'); //mã phải đúng 6 chữ số, sai thì 400
  await customerAuth.resetPassword(v.email(b.email), String(b.code), v.password(b.new_password, 'mật khẩu mới'), 'worker'); //kiểm tra email + mật khẩu mới (≥ 8 ký tự, có chữ và số) -> gọi resetPassword trong customer/auth.service.js (so mã, đổi mật khẩu)
  res.json({ message: 'Đặt lại mật khẩu thành công, hãy đăng nhập bằng mật khẩu mới' }); //trả câu báo về app, app quay về màn Đăng nhập
};

export const changePassword = async (req, res) => { //Đổi mật khẩu (màn Tài khoản)
  const b = body(req); //dữ liệu app gửi lên: { old_password, new_password }
  //req.user.id = id thợ đang đăng nhập (dòng requireWorker bên routes đọc token rồi gắn vào). Các hàm từ đây trở xuống đều dùng
  await auth.changePassword(req.user.id, b.old_password ?? null, v.password(b.new_password, 'mật khẩu mới')); //kiểm tra mật khẩu mới -> gọi changePassword trong worker/auth.service.js (so mật khẩu cũ, sai thì "Mật khẩu cũ không đúng"; đúng thì SỬA users.password_hash)
  res.json({ message: 'Đổi mật khẩu thành công' }); //trả câu báo về app
};

//Mở app: AuthContext hỏi token này của ai
export const authMe = (req, res) => res.json({ user: req.user }); //trả luôn thông tin người dùng mà requireWorker đã đọc từ token (không gọi service)

// ── Hồ sơ & xác minh ────────────────────────────────────────────────────────

//Hồ sơ thợ đầy đủ (useWorkerMe trong AuthContext)
export const me = async (req, res) => res.json(await profile.me(req.user.id)); //Lấy id của thợ đang đăng nhập, gọi hàm me trong profile.service.js để lấy hồ sơ, chờ xong rồi gửi hồ sơ đó về app

export const updateProfile = async (req, res) => { //Cập nhật thông tin cá nhân (họ tên, SĐT, ảnh, giới thiệu, số năm kinh nghiệm)
  const b = body(req); //1. NHẬN dữ liệu app gửi lên
  const f = {}; //gói thông tin đã kiểm tra (chỉ gồm những thứ app có gửi)
  //2. KIỂM TRA từng thông tin, cái nào có gửi thì kiểm tra rồi bỏ vào f; sai thì báo lỗi về app ngay
  if (b.full_name !== undefined) f.full_name = v.text(b.full_name, 'họ tên', { min: 2, max: 100 }); //họ tên (full_name): 2–100 ký tự
  if (b.phone !== undefined) f.phone = v.phone(b.phone); //số điện thoại (phone): đúng dạng SĐT
  if (b.avatar_url !== undefined) f.avatar_url = b.avatar_url === null || b.avatar_url === '' ? null : v.url(b.avatar_url, 'ảnh đại diện'); //ảnh đại diện (avatar_url): để trống = bỏ ảnh, còn lại phải là địa chỉ ảnh đúng dạng
  if (b.bio !== undefined) f.bio = v.text(b.bio, 'giới thiệu', { max: 1000, required: false }); //giới thiệu bản thân (bio): tối đa 1000 ký tự, được để trống
  if (b.experience_years !== undefined) f.experience_years = v.int(b.experience_years, 'số năm kinh nghiệm', { min: 0, max: 60 }); //số năm kinh nghiệm (experience_years): số nguyên 0–60
  res.json(await profile.updateProfile(req.user.id, f)); //3. GIAO cho hàm updateProfile trong profile.service.js (kèm id thợ đang đăng nhập + gói f), rồi GỬI hồ sơ mới về app
};

/** PUT /skills { category_ids: [1, 2] }. Số năm kinh nghiệm là 1 con số chung của thợ (PATCH /profile experience_years) */
export const setSkills = async (req, res) => { //Chọn nhóm dịch vụ nhận làm
  const raw = body(req).category_ids; //lấy danh sách id nhóm app gửi lên, VD [1, 3]
  //không phải danh sách, hoặc danh sách rỗng -> báo lỗi, không lưu gì
  if (!Array.isArray(raw) || !raw.length) throw new AppError(400, 'Chọn ít nhất 1 nhóm dịch vụ nhận làm');
  if (raw.length > 30) throw new AppError(400, 'Chọn tối đa 30 nhóm dịch vụ'); //quá 30 nhóm -> báo lỗi
  //v.id: kiểm tra từng phần tử phải là số nguyên dương (sai thì báo "Nhóm dịch vụ không hợp lệ"), cái này ít khi gặp khi demo, chủ yếu chỉ để tránh việc ai cũng gửi được yêu cầu thẳng tới máy chủ nếu không phải người dùng app
  //hợp lệ thì gọi hàm setSkills trong services/worker/profile.service.js, kèm id thợ đang đăng nhập (req.user.id), rồi gửi kết quả về app
  res.json(await profile.setSkills(req.user.id, raw.map((x) => v.id(x, 'Nhóm dịch vụ'))));
};

//Giấy tờ (CCCD, chứng chỉ…): thêm ảnh / xoá ảnh
export const addDocument = async (req, res) => {
  const b = body(req); //lấy dữ liệu app gửi lên, VD { doc_type: 'id_card_front', file_url: 'http://.../media/2026/12/9f3c...e1.jpg' }
  //doc_type phải là 1 trong 4 loại: id_card_front (CCCD mặt trước), id_card_back (mặt sau), portrait (chân dung), certificate (chứng chỉ); sai thì báo lỗi
  const docType = v.oneOf(b.doc_type, profile.DOC_TYPES, 'loại giấy tờ'); //Dòng này kiểm tra loại giấy tờ app gửi lên có nằm trong danh sách cho phép không, chỉ để phòng trường hợp yêu cầu không đi qua app
  //v.url: file_url phải dài 5–500 ký tự và bắt đầu bằng http:// hoặc https://, sai thì báo "Đường dẫn ảnh không hợp lệ"
  //hợp lệ thì gọi hàm addDocument trong services/worker/profile.service.js, kèm id thợ đang đăng nhập (req.user.id)
  const { document, message } = await profile.addDocument(req.user.id, docType, v.url(b.file_url));
  res.status(201).json({ ...document, message }); //201 = tạo mới thành công; gửi về app ảnh vừa lưu + câu "Đã tải lên CCCD mặt trước"
};

//Xoá 1 ảnh giấy tờ: DELETE /api/worker/documents/:id -> deleteDocument trong profile.service.js (XOÁ 1 dòng worker_documents)
export const deleteDocument = async (req, res) => {
  await profile.deleteDocument(req.user.id, v.id(req.params.id)); //id ảnh trong địa chỉ (số nguyên dương) -> gọi deleteDocument trong profile.service.js
  res.json({ message: 'Đã xoá ảnh' }); //trả câu báo về app
};

//Bấm "Gửi hồ sơ" cho admin duyệt
//gọi hàm submitVerification trong services/worker/profile.service.js, đưa vào id thợ đang bấm nút (req.user.id) để biết nộp hồ sơ của ai
//service làm xong trả về hồ sơ mới -> res.json gửi hồ sơ đó về app
export const submitVerification = async (req, res) => res.json(await profile.submitVerification(req.user.id));

//Lưu tài khoản ngân hàng nhận tiền rút
export const setBankAccount = async (req, res) => {
  const b = body(req); //dữ liệu app gửi lên: { bank_name, account_number, account_holder }
  const holder = v.text(b.account_holder, 'tên chủ tài khoản', { min: 2, max: 150 }).toUpperCase(); //tên chủ tài khoản 2–150 ký tự, đổi sang chữ IN HOA (VD "NGUYEN VAN SANG")
  const number = String(b.account_number ?? '').replace(/\s/g, ''); //số tài khoản, bỏ hết dấu cách
  if (!/^\d{6,20}$/.test(number)) throw new AppError(400, 'Số tài khoản gồm 6–20 chữ số'); //chỉ gồm 6–20 chữ số, sai thì 400
  res.json(await profile.setBank(req.user.id, { bank_name: v.text(b.bank_name, 'tên ngân hàng', { min: 2, max: 100 }), account_number: number, account_holder: holder })); //kiểm tra tên ngân hàng 2–100 ký tự -> gọi setBank trong profile.service.js (SỬA workers.bank_*) -> trả kết quả về app
};

// ── Nhận đơn, vị trí, trang chủ ─────────────────────────────────────────────

const coords = (b, required) => { //kiểm tra vĩ độ, kinh độ app gửi lên (dùng cho 2 hàm bật nhận đơn và cập nhật vị trí)
  const hasLat = b.latitude !== undefined && b.latitude !== null; //app có gửi vĩ độ không
  const hasLng = b.longitude !== undefined && b.longitude !== null; //app có gửi kinh độ không
  if (!hasLat && !hasLng && !required) return null; //không gửi cả 2 và không bắt buộc (tắt nhận đơn) -> null
  if (hasLat !== hasLng) throw new AppError(400, 'Cần gửi đủ cả vĩ độ và kinh độ'); //phòng hờ, demo không gặp: chỉ gửi 1 trong 2
  return {
    latitude: v.number(b.latitude, 'vĩ độ', { min: -90, max: 90 }), //vĩ độ là số trong -90..90 (VD 21.0285)
    longitude: v.number(b.longitude, 'kinh độ', { min: -180, max: 180 }), //kinh độ là số trong -180..180 (VD 105.8542)
  };
};

export const home = async (req, res) => { //Trang chủ
  res.json(await profile.home(req.user.id, { jobItems: jobs.jobItems })); //gọi home trong profile.service.js (đưa kèm hàm jobItems của job.service.js để lấy dịch vụ của các việc đang làm) -> trả dữ liệu Trang chủ
};

export const setAvailability = async (req, res) => { //Bật / tắt nhận đơn
  const b = body(req); //lấy dữ liệu app gửi lên: { online, latitude, longitude } (dùng ở 2 dòng dưới)
  if (typeof b.online !== 'boolean') throw new AppError(400, 'Thiếu trạng thái bật/tắt nhận đơn'); //online không phải true/false -> báo lỗi (Demo không gặp: app luôn gửi true/false)
  res.json(await profile.setAvailability(req.user.id, b.online, coords(b, false))); //gọi hàm setAvailability trong profile.service.js với: id thợ (lấy từ token), bật/tắt, toạ độ (hàm coords ở trên kiểm tra toạ độ; tắt thì không có -> null) · rồi trả kết quả về app
};

export const updateLocation = async (req, res) => { //App gửi vị trí mới của thợ
  const c = coords(body(req), true); //kiểm tra toạ độ, bắt buộc phải có (hàm coords ở trên)
  res.json(await profile.updateLocation(req.user.id, c.latitude, c.longitude)); //gọi updateLocation trong profile.service.js (SỬA vị trí thợ) -> trả kết quả về app
};

// ── Danh mục dịch vụ ────────────────────────────────────────────────────────

//Danh sách nhóm dịch vụ đang bật (màn Nhóm dịch vụ): GET /api/worker/catalog/categories -> listCategories (services/customer/account.service.js, dùng chung với app khách, chỉ ĐỌC service_categories). Không cần đăng nhập
export const categories = async (req, res) => res.json(await catalog.listCategories()); //gọi listCategories -> trả danh sách nhóm

/** Các dịch vụ cụ thể của mọi nhóm (màn Nhóm dịch vụ nhận làm) */
export const services = async (req, res) => res.json(await profile.catalogServices()); //gọi catalogServices trong profile.service.js (chỉ ĐỌC services + service_categories) -> trả danh sách

// ── Thông báo (dùng chung bảng notifications với app khách) ─────────────────

export const listNotifications = async (req, res) => { //Thông báo: danh sách / đánh dấu đã đọc
  const p = v.paging(req.query, 30); //đọc page -> tính offset, mỗi trang mặc định 30
  const result = await notifyService.listNotifications(req.user.id, { unreadOnly: false, ...p }); //gọi listNotifications trong notify.service.js, lấy cả đã đọc và chưa đọc
  res.json({ ...result, page: p.page, pageSize: p.pageSize }); //trả { items, total } kèm số trang
};

//Đánh dấu 1 thông báo đã đọc: PATCH /api/worker/notifications/:id/read -> markRead (notify.service.js)
export const markNotificationRead = async (req, res) => {
  const n = await notifyService.markRead(req.user.id, v.id(req.params.id)); //id thông báo trong địa chỉ -> gọi markRead (SỬA notifications.is_read = TRUE)
  if (!n) throw new AppError(404, 'Không tìm thấy thông báo'); //không phải thông báo của người này / không có -> 404
  res.json(n); //trả thông báo đã đánh dấu đọc
};

//Đánh dấu tất cả đã đọc: PATCH /api/worker/notifications/read-all -> markAllRead (notify.service.js)
export const markAllNotificationsRead = async (req, res) => res.json(await notifyService.markAllRead(req.user.id)); //gọi markAllRead -> trả { updated: số thông báo vừa đổi }
