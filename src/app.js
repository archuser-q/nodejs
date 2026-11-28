/*
TÓM TẮT FILE app.js: cửa chính của máy chủ. Mọi yêu cầu gửi tới máy chủ đều đi qua file này.
File nhìn địa chỉ của yêu cầu để chuyển sang đúng chỗ xử lý: /api/worker -> app thợ, /api/customer -> app khách, /api -> web quản trị.
*/
import express from 'express'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import {env} from './config/env.js'
import routes from './routes/admin/index.js'
import customerRoutes from './routes/customer/index.js'
// [B] App thợ + tải ảnh dùng chung
import workerRoutes from './routes/worker/index.js'
import uploadRoutes, { MEDIA_ROOT } from './routes/upload.routes.js'

import { NotFound, ErrorHandler } from './middlewares/ErrorHandler.js'

const app = express() //tạo máy chủ

const allowedOrigins = env.clientOrigin.split(',').map((o) => o.trim())
app.use(cors({
    // CLIENT_ORIGIN có thể ghi nhiều địa chỉ, cách nhau dấu phẩy (app di động không gửi Origin nên không bị chặn)
    origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
    credentials:  true
}));
app.use(cookieParser());
app.use(express.json()); //giúp máy chủ đọc được dữ liệu app gửi lên (họ tên, email, mật khẩu…)

//chia đường: nhìn địa chỉ của yêu cầu để chuyển sang đúng chỗ xử lý (không kiểm tra người gửi là ai)
app.use('/api', routes); //web quản trị
app.use('/api/customer', customerRoutes); //app khách
app.use('/api/worker', workerRoutes); //app thợ: đăng ký làm thợ (/api/worker/auth/register) đi theo dòng này, sang file routes/worker/index.js
app.use('/api/uploads', uploadRoutes);
app.use('/media', express.static(MEDIA_ROOT, { maxAge: '7d' }));
app.get('/api/health', (req, res) => res.json({ status: 'ok' })); //trang kiểm tra máy chủ đã chạy chưa: mở thấy {"status":"ok"} là chạy

app.use(NotFound);
app.use(ErrorHandler); //có lỗi ở bất kỳ đâu (VD "Email đã được đăng ký") thì gói thành câu trả lời gửi về app, app hiện hộp đỏ

export default app;
