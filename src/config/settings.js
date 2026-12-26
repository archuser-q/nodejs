/*
TÓM TẮT FILE settings.js: CÁC CON SỐ CẤU HÌNH của backend, đổi được mà không sửa code nghiệp vụ.
Cách đọc 1 dòng: num('TÊN_BIẾN', mặc_định) = lấy biến TÊN_BIẾN trong file .env của backend; .env không có dòng đó thì dùng mặc định.
VD dispatcherTickSeconds: num('DISPATCHER_TICK_SECONDS', 2) -> chu kỳ ghép 2 giây (dùng ở dispatcher.js).
Các con số KHÔNG nằm ở đây mà là hằng số trong code: 10 km (RADIUS_KM, scoring.js) · 10 phút (LOCATION_MAX_AGE_MINUTES, candidate.js)
· 60 giây lời mời và 15 phút chờ (OFFER_SECONDS, MAX_WAIT_MINUTES, dispatch.service.js) · trọng số điểm (WEIGHTS, scoring.js)
· 5 ảnh chứng chỉ (MAX_CERTIFICATES, profile.service.js) · 6 ảnh mỗi loại (MAX_PHOTOS_PER_KIND, job.service.js).
*/
/**
 * Cấu hình đọc từ biến môi trường; không đặt thì dùng giá trị mặc định bên dưới (xem .env.example).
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
  minWithdrawal: num('MIN_WITHDRAWAL', 50_000), //rút tối thiểu 50.000đ (createWithdrawal kiểm tra; app tự lấy con số này qua GET /api/worker/wallet)

  // ── Bộ điều phối ghép cặp
  dispatcherEnabled: bool('DISPATCHER_ENABLED', true), // test tắt để tự gọi từng bước
  dispatcherTickSeconds: num('DISPATCHER_TICK_SECONDS', 2), //chu kỳ ghép đơn: mỗi nhịp xong thì chờ 2 giây chạy nhịp tiếp (dispatcher.js)

  // ── Upload ảnh ───────────────────────────────────────────────────────────
  mediaDir: process.env.MEDIA_DIR || 'media',
  publicBaseUrl: str('PUBLIC_BASE_URL'), // VD http://192.168.1.10:3000: trống thì lấy theo request
  uploadMaxMb: num('UPLOAD_MAX_MB', 8), //ảnh tải lên tối đa 8 MB (upload.routes.js)

  // ── Email quên mật khẩu ──────────────────────────────────────────────────
  smtpHost: str('SMTP_HOST'),
  smtpPort: num('SMTP_PORT', 587),
  smtpUser: str('SMTP_USER'),
  smtpPassword: str('SMTP_PASSWORD'),
  smtpFrom: str('SMTP_FROM'),
  passwordResetCodeMinutes: num('PASSWORD_RESET_CODE_MINUTES', 15),
};

export const isProd = process.env.NODE_ENV === 'production';
