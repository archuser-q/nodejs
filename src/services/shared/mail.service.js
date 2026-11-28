/** Gửi email (mã đặt lại mật khẩu). Chưa cấu hình SMTP thì chỉ ghi ra log.  [B] */
import nodemailer from 'nodemailer';
import { settings } from '../../config/settings.js';

export const smtpConfigured = () => !!(settings.smtpHost && settings.smtpFrom);

let transporter = null;

export async function sendEmail(to, subject, text) {
  if (!smtpConfigured()) {
    console.log(`[mail] (chưa cấu hình SMTP) tới ${to}: ${subject}`);
    return false;
  }
  transporter ??= nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpPort === 465,
    // Sai máy chủ thì báo lỗi nhanh, không treo request quên mật khẩu (app chờ tối đa 15 giây)
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
    auth: settings.smtpUser ? { user: settings.smtpUser, pass: settings.smtpPassword } : undefined,
  });
  try {
    await transporter.sendMail({ from: settings.smtpFrom, to, subject, text });
    return true;
  } catch (err) {
    console.error('[mail] gửi thất bại', err.message);
    return false;
  }
}
