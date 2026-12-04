/**
 * Đăng ký / đăng nhập App Khách hàng: email (hoặc SĐT) + mật khẩu, quên / đổi mật khẩu.
 * Quên mật khẩu dùng chung với app thợ (bảng password_reset_codes, mail.service).
 */
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool, q, sql } from '../../config/db.js';
import { env } from '../../config/env.js';
import { isProd, settings } from '../../config/settings.js';
import { AppError } from '../../utils/AppError.js';
import { signToken } from '../../utils/jwt.js';
import { transaction } from '../../utils/tx.js';
import { USER_FIELDS } from '../../middlewares/requireCustomer.js';
import { sendEmail } from '../shared/mail.service.js';

const ROLE_LABEL = { customer: 'khách hàng', worker: 'thợ', admin: 'quản trị' };
const MAX_RESET_ATTEMPTS = 5;
const RESET_COOLDOWN_SECONDS = 60;
const SELECT_AUTH = `SELECT ${USER_FIELDS}, password_hash FROM users`;

const issue = (user, extra = {}) => ({
  token: signToken({ sub: String(user.id), role: user.role }, env.mobileJwtExpiresIn),
  user,
  ...extra,
});

const strip = ({ password_hash, ...user }) => user;

const checkUsable = (user) => {
  if (user.status !== 'active') throw new AppError(403, 'Tài khoản đã bị khoá, vui lòng liên hệ CSKH');
  if (user.role !== 'customer') {
    throw new AppError(403, `Đây là tài khoản ${ROLE_LABEL[user.role] ?? user.role}, không dùng được cho app khách hàng`);
  }
};

const findByEmail = async (db, email) => (await sql(db, `${SELECT_AUTH} WHERE lower(email) = lower($1)`, [email])).rows[0];

// ── Email / SĐT + mật khẩu ──────────────────────────────────────────────────

/** Cần ít nhất email hoặc SĐT (ràng buộc của bảng users). App khách gửi cả hai. */
export async function register({ fullName, email, phone, password }) {
  if (email && (await findByEmail(pool, email))) throw new AppError(409, 'Email đã được đăng ký');
  if (phone && (await q('SELECT 1 FROM users WHERE phone = $1', [phone])).rows.length) {
    throw new AppError(409, 'Số điện thoại đã được đăng ký');
  }
  const { rows } = await q(
    `INSERT INTO users (email, phone, password_hash, full_name, role, last_login_at)
     VALUES ($1, $2, $3, $4, 'customer', NOW())
     RETURNING ${USER_FIELDS}`,
    [email, phone, await bcrypt.hash(password, 10), fullName],
  );
  return issue(rows[0]);
}

export async function login(identifier, password) {
  const byEmail = identifier.includes('@');
  const { rows } = await q(`${SELECT_AUTH} WHERE ${byEmail ? 'lower(email) = lower($1)' : 'phone = $1'} LIMIT 1`, [identifier]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw new AppError(401, byEmail ? 'Sai email hoặc mật khẩu' : 'Sai số điện thoại hoặc mật khẩu');
  }
  checkUsable(user);
  await q('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
  return issue(strip(user));
}

export async function changePassword(userId, oldPassword, newPassword) {
  const { rows } = await q('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!oldPassword || !(await bcrypt.compare(oldPassword, rows[0].password_hash))) throw new AppError(400, 'Mật khẩu cũ không đúng');
  await q('UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [userId, await bcrypt.hash(newPassword, 10)]);
}

// ── Quên mật khẩu (mã 6 số qua email, dùng chung bảng password_reset_codes) ──

/** role: 'customer' (app khách) hoặc 'worker' (app thợ); mã chỉ gửi cho tài khoản đúng loại */
export async function forgotPassword(email, role = 'customer') {
  const generic = `Nếu email đã đăng ký, mã xác nhận gồm 6 chữ số đã được gửi tới hộp thư (hiệu lực ${settings.passwordResetCodeMinutes} phút)`;
  const user = await findByEmail(pool, email);
  // Không tiết lộ email có tồn tại hay không, và không gửi mã cho tài khoản khác loại (VD tài khoản admin)
  if (!user || user.status !== 'active' || user.role !== role) return { message: generic };

  const { rows: last } = await q(
    `SELECT EXTRACT(EPOCH FROM NOW() - created_at) AS ago FROM password_reset_codes
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [user.id],
  );
  if (last[0] && last[0].ago < RESET_COOLDOWN_SECONDS) throw new AppError(429, 'Vui lòng chờ 1 phút rồi gửi lại mã');

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await transaction(async (db) => {
    await sql(db, 'UPDATE password_reset_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL', [user.id]);
    await sql(
      db,
      `INSERT INTO password_reset_codes (user_id, code_hash, expires_at) VALUES ($1, $2, NOW() + make_interval(mins => $3))`,
      [user.id, await bcrypt.hash(code, 10), settings.passwordResetCodeMinutes],
    );
  });
  const sent = await sendEmail(
    user.email,
    '[Thợ Nhanh] Mã đặt lại mật khẩu',
    `Xin chào ${user.full_name},\n\nMã đặt lại mật khẩu của bạn là: ${code}\n` +
      `Mã có hiệu lực trong ${settings.passwordResetCodeMinutes} phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.\n\nThợ Nhanh`,
  );
  // Chạy thử (không phải production) mà chưa cấu hình email hoặc gửi lỗi: trả mã về app để vẫn thử được
  return !isProd && !sent ? { message: generic, debug_code: code } : { message: generic };
}

export async function resetPassword(email, code, newPassword, role = 'customer') {
  const invalid = new AppError(400, 'Mã xác nhận không đúng hoặc đã hết hạn');
  const user = await findByEmail(pool, email);
  if (!user || user.role !== role) throw invalid;
  const ok = await transaction(async (db) => {
    const { rows } = await sql(
      db,
      `SELECT id, code_hash, attempts, expires_at < NOW() AS expired FROM password_reset_codes
       WHERE user_id = $1 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [user.id],
    );
    const rec = rows[0];
    if (!rec || rec.expired || rec.attempts >= MAX_RESET_ATTEMPTS) return false;
    if (!(await bcrypt.compare(code, rec.code_hash))) {
      await sql(db, 'UPDATE password_reset_codes SET attempts = attempts + 1 WHERE id = $1', [rec.id]);
      return false;
    }
    await sql(db, 'UPDATE password_reset_codes SET used_at = NOW() WHERE id = $1', [rec.id]);
    await sql(db, 'UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [user.id, await bcrypt.hash(newPassword, 10)]);
    return true;
  });
  if (!ok) throw invalid;
}
