import { pool } from '../config/db.js';

/**
 * Chạy fn(db, after) trong 1 transaction.
 *  - db: client của transaction (dùng với sql(db, ...))
 *  - after(cb): đăng ký việc làm SAU KHI COMMIT thành công (gửi thông báo, đẩy socket...).
 *    Lỗi trong transaction => ROLLBACK và các việc "after" bị bỏ, nên không báo nhầm cho người dùng.
 */
// ===== HÀM transaction: chạy nhiều lệnh SQL như 1 khối =====
// DÙNG Ở: hầu hết hàm sửa dữ liệu (acceptOffer, advanceStatus, cancelJob, setSkills, createWithdrawal...)
// BEGIN -> chạy fn -> COMMIT (lưu hết). Có lỗi giữa chừng -> ROLLBACK (huỷ hết, như chưa làm gì).
// after(cb): việc làm SAU khi đã lưu xong (gửi thông báo, Socket.IO) để không báo nhầm khi lưu bị lỗi
export async function transaction(fn) {
  const client = await pool.connect(); //mượn 1 kết nối CSDL riêng (mọi lệnh của transaction phải đi chung 1 kết nối)
  const effects = []; //danh sách việc "after" (làm sau khi lưu xong)
  let result; //kết quả fn trả về
  try {
    await client.query('BEGIN'); //bắt đầu transaction
    result = await fn(client, (cb) => effects.push(cb)); //chạy các lệnh của hàm gọi; mỗi lần gọi after(cb) thì cb được cất vào effects, CHƯA chạy
    await client.query('COMMIT'); //không lỗi -> lưu hết
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {}); //có lỗi -> huỷ hết, như chưa làm gì
    throw err; //báo lỗi tiếp lên hàm gọi (controller trả lỗi về app); effects không chạy
  } finally {
    client.release(); //luôn trả kết nối lại cho pool
  }
  for (const cb of effects) { //đã lưu xong -> lần lượt chạy các việc after (gửi thông báo, Socket.IO):
    try {
      await cb(); //chạy 1 việc
    } catch (err) {
      console.error('[after-commit]', err); //việc after lỗi (VD gửi thông báo lỗi) thì chỉ ghi log, dữ liệu đã lưu vẫn giữ
    }
  }
  return result; //trả kết quả cho hàm gọi
}
