/*
TÓM TẮT FILE auth.service.js: nghiệp vụ đăng ký, đăng nhập, đổi mật khẩu của thợ.
Đăng ký (hàm register) chạy 3 bước: 1. kiểm tra email trùng -> 2. lưu vào users + workers (mật khẩu mã hoá) -> 3. cấp token trả về controller.
Các hàm nhỏ phía trên (issue, findByEmail, createWorker…) là phần register và login gọi tới.
*/
/**
 * Đăng ký App Thợ bằng email + mật khẩu; đăng nhập bằng email (hoặc số điện thoại) + mật khẩu.  [B]
 * Token giống app khách: JWT { sub, role } gửi qua header "Authorization: Bearer <token>".
 */
import bcrypt from 'bcryptjs';
import { pool, q, sql } from '../../config/db.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { signToken } from '../../utils/jwt.js';
import { transaction } from '../../utils/tx.js';
import { USER_FIELDS } from '../../middlewares/requireCustomer.js';

const ROLE_LABEL = { customer: 'khách hàng', worker: 'thợ', admin: 'quản trị' };

//CẤP TOKEN (dùng trong register và login bên dưới)
const issue = (user, extra = {}) => ({ //trả về token + thông tin thợ -> để sau này controller gửi về app
  token: signToken({ sub: String(user.id), role: user.role }, env.mobileJwtExpiresIn), //token ghi id thợ + vai trò (worker), hạn 30 ngày
  user, //thông tin thợ
  ...extra,
});

const strip = ({ password_hash, ...user }) => user; //bỏ mật khẩu đã mã hoá ra trước khi gửi về app

const checkUsable = (user) => { //chặn tài khoản bị khoá hoặc không phải tài khoản thợ (dùng trong login)
  if (user.status !== 'active') throw new AppError(403, 'Tài khoản đã bị khoá, vui lòng liên hệ CSKH');
  if (user.role !== 'worker') {
    throw new AppError(403, `Đây là tài khoản ${ROLE_LABEL[user.role] ?? user.role}, không dùng được cho app thợ`);
  }
};

//TÌM TÀI KHOẢN THEO EMAIL (dùng trong register bên dưới)
const findByEmail = async (db, email) =>
  (await sql(db, `SELECT ${USER_FIELDS}, password_hash FROM users WHERE lower(email) = lower($1)`, [email])).rows[0]; //tìm trong bảng users dòng có email này (không phân biệt chữ hoa/thường). Không có thì trả về trống

//LƯU TÀI KHOẢN THỢ VÀO CSDL (dùng trong register bên dưới)
async function createWorker(db, { fullName, email, password }) { 
  const { rows } = await sql(
    db,
    `INSERT INTO users (email, password_hash, full_name, role, last_login_at)
     VALUES ($1, $2, $3, 'worker', NOW())
     RETURNING ${USER_FIELDS}`, //thêm 1 dòng vào bảng users, role = 'worker'. RETURNING = lưu xong trả lại dòng vừa tạo (có id CSDL tự cấp)
    [email, await bcrypt.hash(password, 10), fullName], //giá trị điền vào $1, $2, $3 theo thứ tự. bcrypt.hash = mã hoá mật khẩu, CSDL chỉ lưu bản mã hoá (nên có xem được thẳng csdl cũng không biết được mật khẩu là gì)
  ); //$1, $2… là chỗ điền giá trị riêng, không ghép thẳng vào câu SQL -> chống SQL injection
  await sql(db, 'INSERT INTO workers (user_id) VALUES ($1)', [rows[0].id]); //thêm 1 dòng vào bảng workers, user_id = id vừa tạo ở users. Các cột khác lấy mặc định (chưa gửi hồ sơ, ví 0…)
  return rows[0]; //trả thông tin tài khoản vừa tạo
}

// ── Email + mật khẩu ────────────────────────────────────────────────────────

// ===== ĐĂNG KÝ (controller gọi auth.register) — hàm quan trọng nhất file =====
export async function register({ fullName, email, password }) { //nhận họ tên, email, mật khẩu đã được controller kiểm tra (số điện thoại thợ thêm sau, ở màn Thông tin cá nhân)
  if (await findByEmail(pool, email)) throw new AppError(409, 'Email đã được đăng ký'); //1. email đã có người dùng -> báo lỗi về app (hộp đỏ), dừng luôn
  const user = await transaction((db) => createWorker(db, { fullName, email, password })); //2. lưu vào users + workers. transaction = lưu cả 2 hoặc không lưu gì (lỗi giữa chừng thì huỷ hết, không có tài khoản thiếu dòng workers)
  return issue(user); //3. cấp token và cả thông tin user vừa tạo (xem hàm issue ở trên), trả những cái này về controller (chỗ đang chờ ở dòng const result = await auth.register bên file account.controller.js)
}

// ===== ĐĂNG NHẬP (LoginScreen) =====
export async function login(identifier, password) {
  const byEmail = identifier.includes('@');
  const { rows } = await q(
    `SELECT ${USER_FIELDS}, password_hash FROM users
     WHERE ${byEmail ? 'lower(email) = lower($1)' : 'phone = $1'} LIMIT 1`,
    [identifier],
  );
  const user = rows[0];
  const wrong = byEmail ? 'Sai email hoặc mật khẩu' : 'Sai số điện thoại hoặc mật khẩu';
  if (!user?.password_hash || !(await bcrypt.compare(password, user.password_hash))) throw new AppError(401, wrong); //bcrypt.compare = so mật khẩu vừa nhập với bản mã hoá trong CSDL. Không có tài khoản hoặc sai mật khẩu đều báo chung 1 câu, để người lạ không dò được email nào đã đăng ký
  checkUsable(user);
  // Tài khoản thợ tạo từ nơi khác (VD admin, script) mà chưa có hồ sơ thợ: tạo bù
  await q('INSERT INTO workers (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
  await q('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
  return issue(strip(user)); //đúng hết -> cấp token như đăng ký
}

// ===== ĐỔI MẬT KHẨU (màn Tài khoản): kiểm tra mật khẩu cũ đúng thì lưu mật khẩu mới (đã mã hoá) =====
export async function changePassword(userId, oldPassword, newPassword) {
  const { rows } = await q('SELECT password_hash FROM users WHERE id = $1', [userId]);
  const hash = rows[0]?.password_hash;
  if (!hash || !oldPassword || !(await bcrypt.compare(oldPassword, hash))) {
    throw new AppError(400, 'Mật khẩu cũ không đúng');
  }
  await q('UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [userId, await bcrypt.hash(newPassword, 10)]);
}
