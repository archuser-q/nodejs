/**
 * Cấu hình đọc từ biến môi trường; không đặt thì dùng giá trị mặc định bên dưới (xem .env.example).
 * Phần ví thợ và bộ điều phối do thành viên B phụ trách.
 */
import 'dotenv/config';

const num = (key, def) => {
  const v = process.env[key];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};
const bool = (key, def) => {
  const v = process.env[key];
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
};
const str = (key) => process.env[key]?.trim() || null;

export const settings = {
  // ── Thu nhập, ví ─────────────────────────────────────────────────────────
  // Khách trả qua MoMo / VNPay, không nhận tiền mặt: nền tảng giữ tiền -> ví thợ cộng phần thực nhận
  // -> thợ rút về ngân hàng, thành công ngay (giả lập chuyển khoản, không cần admin duyệt).
  commissionRate: num('COMMISSION_RATE', 0.15), // phí nền tảng trên tổng tiền đơn
  minWithdrawal: num('MIN_WITHDRAWAL', 50_000),

  // ── Bộ điều phối ghép cặp (thông số thuật toán cố định trong algorithms/scoring.js, matching/dispatch.service.js)
  dispatcherEnabled: bool('DISPATCHER_ENABLED', true), // test tắt để tự gọi từng bước
  dispatcherTickSeconds: num('DISPATCHER_TICK_SECONDS', 2),

  // ── Upload ảnh ───────────────────────────────────────────────────────────
  mediaDir: process.env.MEDIA_DIR || 'media',
  publicBaseUrl: str('PUBLIC_BASE_URL'), // VD http://192.168.1.10:3000 — trống thì lấy theo request
  uploadMaxMb: num('UPLOAD_MAX_MB', 8),

  // ── Đăng nhập Google / Facebook ──────────────────────────────────────────
  googleWebClientId: str('GOOGLE_WEB_CLIENT_ID'),
  googleAndroidClientId: str('GOOGLE_ANDROID_CLIENT_ID'),
  googleIosClientId: str('GOOGLE_IOS_CLIENT_ID'),
  facebookAppId: str('FACEBOOK_APP_ID'),
  facebookAppSecret: str('FACEBOOK_APP_SECRET'),

  // ── Email quên mật khẩu ──────────────────────────────────────────────────
  smtpHost: str('SMTP_HOST'),
  smtpPort: num('SMTP_PORT', 587),
  smtpUser: str('SMTP_USER'),
  smtpPassword: str('SMTP_PASSWORD'),
  smtpFrom: str('SMTP_FROM'),
  passwordResetCodeMinutes: num('PASSWORD_RESET_CODE_MINUTES', 15),

  // ── Thông báo đẩy (Expo Push) ────────────────────────────────────────────
  pushEnabled: bool('PUSH_ENABLED', false),
};

export const isProd = process.env.NODE_ENV === 'production';
