/**
 * Tải ảnh lên (dùng chung app thợ / app khách): giấy tờ thợ, ảnh trước/sau, ảnh chat, ảnh đại diện.
 *
 *   POST /api/uploads   multipart/form-data, trường "file"   ->   201 { url, path, size, content_type }
 *
 * Ảnh lưu ở MEDIA_DIR (mặc định thư mục media/), phục vụ tại /media/... ; tên file là chuỗi ngẫu nhiên
 * nên không đoán được đường dẫn. Định dạng nhận theo vài byte đầu của file (không tin Content-Type client gửi).
 */
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { Router } from 'express';
import multer from 'multer';
import { settings } from '../config/settings.js';
import { AppError } from '../utils/AppError.js';
import { requireMobileUser } from '../middlewares/requireWorker.js';

export const MEDIA_ROOT = path.resolve(settings.mediaDir); //đường dẫn đầy đủ tới thư mục media trên máy chạy backend

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: settings.uploadMaxMb * 1024 * 1024, files: 1 } }); //multer = thư viện đọc file gửi lên: giữ file trong bộ nhớ, tối đa settings.uploadMaxMb MB (8 MB), mỗi lần 1 file

//nhận dạng loại ảnh bằng vài byte đầu của file (jpg / png / webp / heic); không phải ảnh thì null -> từ chối
function detect(buf) {
  if (buf.length < 12) return null; //file quá ngắn -> không phải ảnh
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'; //3 byte đầu FF D8 FF -> JPG
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'; //8 byte đầu đúng dấu PNG -> PNG
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp'; //có chữ RIFF ... WEBP -> WEBP
  if (buf.toString('ascii', 4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'mif1', 'msf1', 'heif'].includes(buf.toString('ascii', 8, 12))) { //có chữ ftyp + loại heic/heif... -> HEIC (ảnh iPhone)
    return 'heic'; //trả đuôi heic
  }
  return null; //không khớp loại nào -> không phải ảnh
}

/** Địa chỉ công khai của API để ghép URL ảnh (PUBLIC_BASE_URL, không có thì theo request) */
//phần đầu đường dẫn ảnh: lấy PUBLIC_BASE_URL trong .env (VD http://192.168.1.92:3000); không có thì lấy theo địa chỉ app vừa gọi tới.
//Vì đường dẫn đầy đủ được LƯU vào CSDL lúc tải lên, đổi IP máy tính thì ảnh cũ vẫn mang IP cũ
export const publicBase = (req) => (settings.publicBaseUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

/** Lưu 1 buffer ảnh vào thư mục media, trả về đường dẫn tương đối YYYY/MM/<uuid>.<ext> */
//lưu ảnh vào thư mục media/<năm>/<tháng>/<tên ngẫu nhiên>.<đuôi>, trả về phần đường dẫn đó
export async function saveImage(buf, ext) {
  const now = new Date(); //bây giờ (để lấy năm, tháng)
  const rel = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${crypto.randomUUID().replaceAll('-', '')}.${ext}`; //VD "2026/12/9f3c...e1.jpg": năm/tháng/tên ngẫu nhiên.đuôi
  const dest = path.join(MEDIA_ROOT, rel); //đường dẫn đầy đủ của file trên máy
  await fs.mkdir(path.dirname(dest), { recursive: true }); //tạo thư mục năm/tháng nếu chưa có
  await fs.writeFile(dest, buf); //ghi ảnh ra ổ đĩa
  return rel; //trả phần đường dẫn "2026/12/...jpg"
}

const router = Router(); //tạo bộ định tuyến; app.js gắn nó vào /api/uploads

// ===== API POST /api/uploads: TẢI 1 ẢNH LÊN =====
// CHẠY KHI: app gọi uploadImage (client.ts) ở các màn Giấy tờ, Chi tiết việc, Chat, ảnh đại diện
// Thứ tự: requireMobileUser (phải đăng nhập) -> multer đọc file (quá giới hạn MB -> 413) -> kiểm tra đúng là ảnh -> saveImage
//         -> trả { url } đầy đủ. Chưa ghi CSDL: app gửi url này kèm API tiếp theo (addDocument, addPhotos, sendMessage...)
router.post( //POST /api/uploads chạy lần lượt 3 bước dưới:
  '/', //địa chỉ gốc của router = /api/uploads
  requireMobileUser, //bước 1: phải đăng nhập (khách hoặc thợ), không thì 401
  (req, res, next) => //bước 2: multer đọc file trong trường "file"
    upload.single('file')(req, res, (err) => {
      if (err?.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, `Ảnh tối đa ${settings.uploadMaxMb} MB`)); //file quá giới hạn MB -> 413
      if (err) return next(new AppError(400, 'Tệp gửi lên không hợp lệ')); //lỗi đọc file khác -> 400
      next(); //đọc được -> sang bước 3
    }),
  async (req, res) => { //bước 3: kiểm tra và lưu ảnh
    if (!req.file) throw new AppError(400, 'Thiếu tệp ảnh (trường "file")'); //không có file -> 400
    const ext = detect(req.file.buffer); //nhận dạng loại ảnh bằng byte đầu (hàm detect ở trên)
    if (!ext) throw new AppError(400, 'Chỉ nhận ảnh JPG, PNG, WEBP hoặc HEIC'); //không phải ảnh -> 400
    const rel = await saveImage(req.file.buffer, ext); //lưu vào thư mục media (hàm saveImage ở trên)
    res.status(201).json({ url: `${publicBase(req)}/media/${rel}`, path: rel, size: req.file.size, content_type: `image/${ext}` }); //trả url đầy đủ, VD http://192.168.1.92:3000/media/2026/12/...jpg (mã 201)
  },
);

export default router; //app.js import router này
