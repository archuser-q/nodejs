/*
TÓM TẮT FILE finance.service.js: nghiệp vụ TIỀN của thợ.
- Tiền vào ví: khách thanh toán (app khách) -> recordPaidOrder: chốt phí 15% vào orders.commission_amount, cộng phần còn lại vào workers.wallet_balance.
- Tiền ra: thợ rút -> createWithdrawal: trừ ví, THÊM worker_withdrawals, thành công ngay (giả lập chuyển khoản).
- Mỗi lần ví đổi đều THÊM 1 dòng worker_transactions (sổ ví: số tiền +/- và số dư sau đó) qua hàm addWalletTxn.
- Các hàm còn lại chỉ ĐỌC để hiện tab Thu nhập, Lịch sử ví, Đánh giá.
*/
/**
 * App thợ: ví, thu nhập theo ngày / tuần / tháng, rút tiền, đánh giá của khách.
 *
 * Không nhận tiền mặt: khách trả qua MoMo / VNPay -> nền tảng giữ tiền -> ví thợ cộng phần thực nhận
 * (tổng tiền − 15 % phí) -> thợ rút về ngân hàng: trừ ví và báo thành công ngay (giả lập chuyển khoản,
 * giống thanh toán MoMo / VNPay giả lập phía khách; không cần admin duyệt).
 * Số dư = workers.wallet_balance (không âm); mỗi biến động là 1 dòng worker_transactions (kèm balance_after).
 */
import crypto from 'crypto';
import { pool, q, sql } from '../../config/db.js';
import { settings } from '../../config/settings.js';
import { AppError } from '../../utils/AppError.js';
import { transaction } from '../../utils/tx.js';
import { givenName, money } from '../../utils/vn.js';
import { notify } from '../shared/notify.service.js';
import { commissionOf } from './state.js';
import { DAY, vnDayOfMonth, vnDayStart, vnKey, vnMonthStart, vnWeekStart, vnWeekday } from './time.js';

const PAYMENT_LABEL = { momo: 'MoMo', vnpay: 'VNPay' }; //tên hiện trong ghi chú sổ ví
const WEEKDAY_SHORT = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']; //chữ dưới cột biểu đồ theo thứ trong tuần
const PERIOD_LABEL = { today: 'Hôm nay', week: 'Tuần này', month: 'Tháng này' }; //tên kỳ gửi về app (app hiện "Thực nhận tuần này"...)

// ── Sổ ví ─────────────────────────────────────────────────────────────────────

/** Ghi 1 biến động ví (khoá dòng thợ để số dư không lệch khi 2 giao dịch cùng lúc). Đơn đã ghi loại này rồi thì bỏ qua. */
// ===== HÀM addWalletTxn: GHI 1 BIẾN ĐỘNG VÍ =====
// DÙNG Ở: recordPaidOrder (tiền đơn, amount dương) và createWithdrawal (rút tiền, amount âm), luôn chạy trong transaction của hàm gọi
// CSDL: SỬA workers.wallet_balance = wallet_balance + amount · THÊM worker_transactions (worker_id, order_id, withdrawal_id, type, amount, balance_after, note)
export async function addWalletTxn(db, { workerId, type, amount, orderId = null, withdrawalId = null, note, at = null }) {
  if (orderId) { //biến động gắn với 1 đơn (tiền đơn):
    const { rows } = await sql(db, 'SELECT 1 FROM worker_transactions WHERE order_id = $1 AND type = $2', [orderId, type]); //xem đơn này đã có dòng sổ ví cùng loại chưa
    if (rows.length) return null; //phòng hờ: đơn này đã cộng tiền rồi thì không cộng lần 2
  }
  const { rows: w } = await sql(
    db,
    'UPDATE workers SET wallet_balance = wallet_balance + $2, updated_at = NOW() WHERE user_id = $1 RETURNING wallet_balance',
    [workerId, amount], //SỬA workers.wallet_balance = số dư cũ + amount (amount âm thì là trừ), lấy lại số dư mới (RETURNING)
  );
  if (!w[0]) return null; //không tìm thấy thợ -> thôi
  const { rows } = await sql(
    db,
    `INSERT INTO worker_transactions (worker_id, order_id, withdrawal_id, type, amount, balance_after, note, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, NOW()))
     RETURNING id, type, amount, balance_after, note, order_id, created_at`,
    [workerId, orderId, withdrawalId, type, amount, w[0].wallet_balance, note, at], //THÊM 1 dòng worker_transactions: thợ, đơn / lần rút, loại, số tiền, số dư sau đó, ghi chú, thời điểm (không có thì NOW())
  );
  return rows[0]; //trả dòng sổ ví vừa ghi
}

/**
 * Gọi khi khách thanh toán đơn thành công (từ settlePayment của app khách, cùng transaction):
 * chốt phí nền tảng của đơn + cộng phần thực nhận vào ví thợ. Gọi lặp lại không sao (chỉ ghi 1 lần).
 */
// ===== HÀM recordPaidOrder: CỘNG TIỀN ĐƠN VÀO VÍ THỢ =====
// CHẠY KHI: khách thanh toán thành công trên app khách (code thanh toán của Thành trong interaction.service.js gọi hàm này, cùng transaction)
// CSDL: ĐỌC orders + payments (lần trả thành công) · SỬA orders.commission_amount (15%) · gọi addWalletTxn (type 'earning')
// VD: khách trả 300.000đ -> phí 45.000đ -> ví Sáng +255.000đ, sổ ví ghi "Đơn TN00201 · MoMo"
export async function recordPaidOrder(db, orderId) {
  const { rows } = await sql(
    db,
    `SELECT o.id, o.code, o.worker_id, p.method, p.amount, p.paid_at
     FROM orders o JOIN payments p ON p.order_id = o.id AND p.status = 'success'
     WHERE o.id = $1 ORDER BY p.paid_at DESC NULLS LAST LIMIT 1`,
    [orderId], //đọc đơn + lần thanh toán thành công gần nhất (payments.status = 'success')
  );
  const r = rows[0]; //kết quả (không có thì undefined)
  if (!r?.worker_id) return null; //phòng hờ: không có lần trả thành công hoặc đơn chưa có thợ -> thôi
  const gross = Number(r.amount); //tiền khách trả (VD 300000)
  const commission = commissionOf(gross); //phí nền tảng = 15% tiền khách trả (commissionOf trong state.js)
  await sql(db, 'UPDATE orders SET commission_amount = COALESCE(commission_amount, $2), updated_at = NOW() WHERE id = $1', [ //SỬA orders.commission_amount = phí (chỉ ghi nếu chưa có)
    orderId,
    commission,
  ]);
  return addWalletTxn(db, { //cộng vào ví thợ qua hàm addWalletTxn ở trên:
    workerId: r.worker_id, //thợ của đơn
    orderId,
    type: 'earning', //loại: tiền đơn
    amount: gross - commission, //số tiền cộng = khách trả − phí (VD 255000)
    note: `Đơn ${r.code} · ${PAYMENT_LABEL[r.method] ?? r.method}`, //ghi chú sổ ví, VD "Đơn TN00201 · MoMo"
    at: r.paid_at, //thời điểm ghi = lúc khách trả
  });
}

// ── Thu nhập ──────────────────────────────────────────────────────────────────

/** Các đơn đã thanh toán của thợ trong [start, end): gross = tiền khách trả, net = gross - hoa hồng */
async function earningRows(workerId, start, end) { //dùng chung cho earningsSummary và incomeBetween
  const { rows } = await q(
    `SELECT o.id AS order_id, o.code, s.name AS service_name, p.amount AS gross,
            COALESCE(o.commission_amount, ROUND(p.amount * $4)) AS commission, p.method, p.paid_at
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     JOIN services s ON s.id = o.service_id
     WHERE o.worker_id = $1 AND p.status = 'success' AND p.paid_at >= $2 AND p.paid_at < $3
     ORDER BY p.paid_at`,
    [workerId, new Date(start), new Date(end), settings.commissionRate], //đọc các lần trả thành công của đơn thuộc thợ này, trả trong khoảng [start, end)
  );
  return rows.map((r) => ({ ...r, net: r.gross - r.commission, t: new Date(r.paid_at).getTime() })); //thêm net (thực nhận = khách trả − phí) và t (thời điểm trả, dạng số) cho mỗi dòng
}

//tổng số đơn, tiền khách trả, tiền thực nhận trong 1 khoảng thời gian (Trang chủ dùng cho ô thu nhập hôm nay)
export async function incomeBetween(workerId, start, end) {
  const rows = await earningRows(workerId, start, end); //các đơn đã trả trong khoảng
  return {
    completed: rows.length, //số đơn
    gross_income: rows.reduce((s, r) => s + r.gross, 0), //tổng khách trả
    net_income: rows.reduce((s, r) => s + r.net, 0), //tổng thực nhận
  };
}

//mốc bắt đầu / kết thúc theo giờ Việt Nam: hôm nay, tuần này (từ thứ 2), tháng này
function windows(period, now) {
  if (period === 'today') { //Hôm nay: từ 0h hôm nay đến 0h mai
    const start = vnDayStart(now); //0h hôm nay (giờ Việt Nam)
    return { start, end: start + DAY }; //đến 0h ngày mai
  }
  if (period === 'week') { //Tuần này: từ 0h thứ 2 đến hết chủ nhật
    const start = vnWeekStart(now); //0h thứ 2 tuần này
    return { start, end: start + 7 * DAY }; //đến 0h thứ 2 tuần sau
  }
  return { start: vnMonthStart(now), end: vnMonthStart(now, 1) }; //Tháng này: từ ngày 1 tháng này đến ngày 1 tháng sau
}

// ===== HÀM earningsSummary: TỔNG THU NHẬP + BIỂU ĐỒ (tab Thu nhập) =====
// CHẠY KHI: mở tab Thu nhập / đổi Hôm nay - Tuần này - Tháng này -> GET /api/worker/earnings/summary?period=...
// CSDL: chỉ ĐỌC payments (status 'success'), orders, services. Chỉ tính đơn KHÁCH ĐÃ TRẢ, theo thời điểm trả (payments.paid_at)
// Trả: totals (số đơn, khách trả, phí, thực nhận), chart (từng ngày), unpaid_orders (đơn xong mà khách chưa trả -> dải vàng)
export async function earningsSummary(workerId, period) {
  const now = Date.now(); //bây giờ
  const { start, end } = windows(period, now); //mốc đầu / cuối của kỳ đang chọn (hàm windows ở trên)
  const rows = await earningRows(workerId, start, end); //các đơn khách đã trả trong kỳ
  const sum = (list, key) => list.reduce((s, r) => s + r[key], 0); //hàm cộng 1 cột của danh sách

  // Biểu đồ: Hôm nay -> 7 ngày gần nhất; Tuần -> T2..CN; Tháng -> từng ngày trong tháng
  let days; //các ngày (cột) của biểu đồ
  if (period === 'today') days = Array.from({ length: 7 }, (_, i) => vnDayStart(now) - (6 - i) * DAY); //tab Hôm nay: 7 ngày gần nhất (hôm nay là cột cuối)
  else days = Array.from({ length: Math.round((end - start) / DAY) }, (_, i) => start + i * DAY); //tab Tuần / Tháng: mỗi ngày trong kỳ 1 cột
  const chartRows = await earningRows(workerId, days[0], days[days.length - 1] + DAY); //các đơn đã trả từ ngày đầu tới hết ngày cuối của biểu đồ
  const buckets = new Map(days.map((d) => [vnKey(d), { net: 0, orders: 0 }])); //mỗi ngày 1 "rổ" bắt đầu từ 0đ, 0 đơn
  for (const r of chartRows) { //bỏ từng đơn vào rổ của ngày khách trả:
    const b = buckets.get(vnKey(r.t)); //rổ của ngày đó
    if (b) { //ngày trả nằm trong biểu đồ thì:
      b.net += r.net; //cộng tiền thực nhận
      b.orders += 1; //cộng 1 đơn
    }
  }
  const todayKey = vnKey(now); //ngày hôm nay dạng "2026-12-25"
  const chart = days.map((d) => { //dựng dữ liệu biểu đồ, mỗi ngày 1 cột:
    const key = vnKey(d); //ngày dạng "2026-12-25"
    const label = period === 'month' ? String(vnDayOfMonth(d)) : key === todayKey ? 'Nay' : WEEKDAY_SHORT[vnWeekday(d)]; //chữ dưới cột: tab Tháng -> số ngày "25" · tab khác -> "T2".."CN", hôm nay -> "Nay"
    return { key, label, ...buckets.get(key) }; //1 cột: ngày, chữ, tiền thực nhận, số đơn
  });

  const { rows: unpaid } = await q( //câu SQL dưới giải thích ở dòng [workerId] cuối câu
    `SELECT COUNT(*)::int AS n, COALESCE(SUM(COALESCE(final_price, estimated_price + extra_amount)), 0) AS amount
     FROM orders o WHERE o.worker_id = $1 AND o.status = 'completed'
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'success')`,
    [workerId], //đếm đơn đã HOÀN THÀNH mà CHƯA có lần trả thành công + tổng tiền các đơn đó (-> dải vàng ở tab Thu nhập)
  );
  return {
    period, //kỳ đang xem: today / week / month
    label: PERIOD_LABEL[period], //"Hôm nay" / "Tuần này" / "Tháng này"
    start: new Date(start), //mốc đầu kỳ
    end: new Date(end), //mốc cuối kỳ
    totals: { //tổng của kỳ:
      orders: rows.length, //số đơn đã trả
      gross: sum(rows, 'gross'), //tổng khách trả
      commission: sum(rows, 'commission'), //tổng phí nền tảng
      net: sum(rows, 'net'), //tổng thực nhận
    },
    chart, //dữ liệu các cột biểu đồ
    unpaid_orders: unpaid[0].n, //số đơn chờ khách trả
    unpaid_amount: unpaid[0].amount, //tổng tiền các đơn đó
  };
}

// ===== HÀM earningsHistory: THU NHẬP TỪNG ĐƠN =====
// CHẠY KHI: "Thu nhập gần đây" ở tab Thu nhập (5 dòng) và màn Thu nhập theo đơn -> GET /api/worker/earnings?page=...
// CSDL: chỉ ĐỌC payments, orders, services · net_amount = tiền khách trả − phí
export async function earningsHistory(workerId, { pageSize, offset }) {
  const { rows } = await q(
    `SELECT o.id AS order_id, o.code, s.name AS service_name, p.amount AS gross_amount,
            COALESCE(o.commission_amount, ROUND(p.amount * $4)) AS commission_amount,
            p.method AS payment_method, p.paid_at AS created_at, COUNT(*) OVER()::int AS total
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     JOIN services s ON s.id = o.service_id
     WHERE o.worker_id = $1 AND p.status = 'success'
     ORDER BY p.paid_at DESC, o.id DESC
     LIMIT $2 OFFSET $3`,
    [workerId, pageSize, offset, settings.commissionRate], //đọc các lần trả thành công của đơn thuộc thợ, mới nhất trước, lấy đúng 1 trang ($2 dòng, bỏ $3 dòng đầu)
  );
  return {
    items: rows.map(({ total, ...r }) => ({ ...r, net_amount: r.gross_amount - r.commission_amount })), //mỗi dòng thêm net_amount = khách trả − phí (bỏ cột total)
    total: rows[0]?.total ?? 0, //tổng số đơn đã trả (app dùng để chia trang, hiện "n đơn đã thanh toán")
  };
}

// ── Ví & rút tiền ─────────────────────────────────────────────────────────────

const WD_FIELDS = 'id, amount, bank_name, account_number, account_holder, transaction_code, created_at'; //các cột của 1 lần rút trả về app

/** Tài khoản ngân hàng của thợ (lưu ngay trong bảng workers); chưa liên kết thì trả null */
// DÙNG Ở: wallet, createWithdrawal (file này) và hàm me (profile.service.js). CSDL: chỉ ĐỌC workers.bank_*
export async function getBank(db, workerId) {
  const { rows } = await sql(
    db,
    `SELECT bank_name, bank_account_number AS account_number, bank_account_holder AS account_holder,
            bank_updated_at AS updated_at
     FROM workers WHERE user_id = $1 AND bank_name IS NOT NULL`,
    [workerId], //đọc ngân hàng của thợ; chưa liên kết (bank_name trống) thì không có dòng nào
  );
  return rows[0] ?? null; //có -> { bank_name, account_number, account_holder } · chưa liên kết -> null
}

// ===== HÀM wallet: SỐ DƯ VÍ =====
// CHẠY KHI: tab Thu nhập, màn Rút tiền, tab Tài khoản -> GET /api/worker/wallet
// CSDL: chỉ ĐỌC workers.wallet_balance + tài khoản ngân hàng · min_withdrawal lấy từ settings (config/settings.js)
export async function wallet(workerId) {
  const [{ rows: w }, bank] = await Promise.all([ //đọc cùng lúc 2 thứ:
    q('SELECT wallet_balance FROM workers WHERE user_id = $1', [workerId]), //số dư ví (workers.wallet_balance)
    getBank(pool, workerId), //tài khoản ngân hàng (hàm getBank ở trên)
  ]);
  const balance = w[0]?.wallet_balance ?? 0; //không có thì 0
  return {
    balance,
    min_withdrawal: settings.minWithdrawal, //mức rút tối thiểu (50.000đ) để app hiện "Tối thiểu ..." và khoá nút Rút
    bank_account: bank,
  };
}

/** Bộ lọc 3 tab của màn Lịch sử ví: Toàn bộ / Tiền vào / Tiền rút */
const TX_KIND = { all: 'TRUE', in: 't.amount > 0', out: "t.type = 'withdraw'" }; //điều kiện lọc ghép vào câu SQL: all = không lọc · in = số tiền dương · out = dòng rút tiền

/** Lịch sử ví (mới nhất trước). kind: all = toàn bộ · in = tiền vào (thu nhập đơn) · out = tiền rút; dòng rút tiền kèm mã giao dịch */
// CHẠY KHI: màn Lịch sử ví -> GET /api/worker/wallet/transactions?kind=all|in|out
// CSDL: chỉ ĐỌC worker_transactions (kèm mã giao dịch từ worker_withdrawals nếu là dòng rút tiền)
export async function transactions(workerId, { kind = 'all', pageSize, offset }) {
  const { rows } = await q(
    `SELECT t.id, t.type, t.amount, t.balance_after, t.note, t.order_id, t.withdrawal_id, t.created_at,
            wd.transaction_code,
            COUNT(*) OVER()::int AS total
     FROM worker_transactions t LEFT JOIN worker_withdrawals wd ON wd.id = t.withdrawal_id
     WHERE t.worker_id = $1 AND ${TX_KIND[kind]}
     ORDER BY t.created_at DESC, t.id DESC LIMIT $2 OFFSET $3`,
    [workerId, pageSize, offset], //đọc sổ ví của thợ theo bộ lọc, mới nhất trước, 1 trang; dòng rút tiền lấy kèm mã giao dịch (worker_withdrawals.transaction_code)
  );
  return { items: rows.map(({ total, ...t }) => t), total: rows[0]?.total ?? 0 }; //các dòng (bỏ cột total) + tổng số dòng
}

/**
 * Thợ rút tiền: kiểm tra (đã liên kết ngân hàng, từ mức tối thiểu, không vượt số dư) -> trừ ví -> lệnh rút "Thành công" ngay.
 * App chưa nối dịch vụ chi hộ của ngân hàng nên việc chuyển khoản là GIẢ LẬP (mã giao dịch SANDBOX-WD-...),
 * giống thanh toán MoMo / VNPay giả lập phía khách. Không có bước admin duyệt.
 */
// ===== HÀM createWithdrawal: THỢ RÚT TIỀN =====
// CHẠY KHI: bấm Rút ở màn Rút tiền (WalletScreens.tsx) -> POST /api/worker/wallet/withdrawals { amount }
// DÙNG Ở: withdraw trong finance.controller.js
// CSDL: khoá dòng workers · THÊM worker_withdrawals (mã SANDBOX-WD-...) · addWalletTxn trừ ví (type 'withdraw', số âm) · báo thợ "Rút tiền thành công"
export async function createWithdrawal(workerId, amount) {
  return transaction(async (db, after) => { //mọi lệnh chạy chung 1 transaction; lỗi giữa chừng thì huỷ hết (ví không bị trừ)
    // Khoá dòng thợ để 2 lệnh rút cùng lúc không vượt số dư
    const { rows: w } = await sql(db, 'SELECT wallet_balance FROM workers WHERE user_id = $1 FOR UPDATE', [workerId]); //đọc số dư và KHOÁ dòng thợ (lệnh rút thứ 2 cùng lúc phải chờ lệnh này xong)
    const bank = await getBank(db, workerId); //tài khoản ngân hàng của thợ
    if (!bank) throw new AppError(400, 'Hãy liên kết tài khoản ngân hàng trước khi rút tiền'); //phòng hờ, demo không gặp: chưa liên kết thì app đưa sang màn Ngân hàng liên kết
    if (amount < settings.minWithdrawal) throw new AppError(400, `Số tiền rút tối thiểu ${money(settings.minWithdrawal)}`); //dưới mức tối thiểu (settings.minWithdrawal). Muốn đổi mức tối thiểu: sửa ở config/settings.js, app tự lấy theo (min_withdrawal)
    const balance = Number(w[0]?.wallet_balance ?? 0); //số dư hiện tại
    if (amount > balance) throw new AppError(400, `Số dư chỉ còn ${money(balance)}`); //rút quá số dư

    const { rows } = await sql(
      db,
      `INSERT INTO worker_withdrawals (worker_id, amount, bank_name, account_number, account_holder, transaction_code)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${WD_FIELDS}`,
      [workerId, amount, bank.bank_name, bank.account_number, bank.account_holder, `SANDBOX-WD-${crypto.randomBytes(5).toString('hex').toUpperCase()}`], //THÊM 1 dòng worker_withdrawals: thợ, số tiền, ngân hàng nhận, mã giao dịch giả lập SANDBOX-WD-xxxxxxxxxx
    );
    const wd = rows[0]; //lần rút vừa tạo
    const account = `${bank.bank_name} ****${bank.account_number.slice(-4)}`; //VD "Vietcombank ****1234"
    await addWalletTxn(db, { workerId, type: 'withdraw', amount: -amount, withdrawalId: wd.id, note: account }); //TRỪ ví (số âm) + ghi sổ ví loại 'withdraw' (hàm addWalletTxn ở đầu file)
    after(() => //lưu xong mới:
      notify(workerId, { //THÊM 1 dòng notifications "Rút tiền thành công" cho thợ + gửi 'notification:new'
        title: 'Rút tiền thành công',
        body: `${money(amount)} đã chuyển về ${account}`,
        type: 'payment',
        data: { withdrawal_id: wd.id },
      }),
    );
    return wd; //trả lần rút về app (app hiện hộp xanh kèm mã giao dịch)
  });
}

/** Lịch sử rút tiền của mọi thợ (trang Tài chính của web admin, chỉ để xem) */
// (web admin của Quân dùng, không thuộc app thợ)
export async function listAllWithdrawals({ pageSize, offset }) {
  const { rows } = await q(
    `SELECT wd.id, wd.worker_id, u.full_name AS worker_name, u.phone AS worker_phone, wd.amount, wd.bank_name,
            wd.account_number, wd.account_holder, wd.transaction_code, wd.created_at,
            COUNT(*) OVER()::int AS total
     FROM worker_withdrawals wd JOIN users u ON u.id = wd.worker_id
     ORDER BY wd.created_at DESC, wd.id DESC LIMIT $1 OFFSET $2`,
    [pageSize, offset],
  );
  return { items: rows.map(({ total, ...w }) => w), total: rows[0]?.total ?? 0 };
}

// ── Đánh giá của khách ────────────────────────────────────────────────────────

// ===== HÀM reviews: ĐÁNH GIÁ CỦA KHÁCH (màn Đánh giá) =====
// CHẠY KHI: GET /api/worker/reviews?rating=...&page=...
// CSDL: chỉ ĐỌC reviews (+ users, orders, services) · trả kèm phân bố số sao và trung bình cộng (không làm mượt như scoring.js)
export async function reviews(workerId, rating, { pageSize, offset }) {
  const [{ rows: dist }, { rows }] = await Promise.all([ //chạy cùng lúc 2 câu đọc:
    q('SELECT rating, COUNT(*)::int AS n FROM reviews WHERE worker_id = $1 GROUP BY rating', [workerId]), //câu 1: đếm số đánh giá theo từng số sao (VD 5 sao: 8, 4 sao: 2)
    q(
      `SELECT r.id, r.order_id, o.code, r.rating, r.comment, u.full_name AS customer_name,
              s.name AS service_name, r.created_at, COUNT(*) OVER()::int AS total
       FROM reviews r
       JOIN users u ON u.id = r.customer_id
       JOIN orders o ON o.id = r.order_id
       JOIN services s ON s.id = o.service_id
       WHERE r.worker_id = $1 AND ($2::int IS NULL OR r.rating = $2)
       ORDER BY r.created_at DESC LIMIT $3 OFFSET $4`,
      [workerId, rating ?? null, pageSize, offset], //câu 2: danh sách đánh giá mới nhất trước, 1 trang; rating có giá trị thì chỉ lấy đúng số sao đó (bấm chip "5★"), null thì lấy hết
    ),
  ]);
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }; //bảng 1–5 sao, mặc định 0
  for (const d of dist) distribution[d.rating] = d.n; //điền số đếm của câu 1 vào bảng
  const count = Object.values(distribution).reduce((a, b) => a + b, 0); //tổng số đánh giá
  const avg = count ? Math.round((Object.entries(distribution).reduce((s, [k, v]) => s + k * v, 0) / count) * 100) / 100 : null; //trung bình sao = tổng (sao × số lượt) / tổng lượt, làm tròn 2 chữ số; chưa có đánh giá nào thì null
  return {
    items: rows.map(({ total, customer_name, ...r }) => ({ ...r, customer_name: givenName(customer_name) })), //mỗi đánh giá chỉ để tên gọi của khách ("Trần Thị Bình" -> "Bình", givenName trong utils/vn.js), bỏ cột total
    total: rows[0]?.total ?? 0, //tổng số đánh giá theo bộ lọc (để chia trang)
    summary: { rating_avg: avg, rating_count: count, distribution }, //phần đầu màn Đánh giá: điểm trung bình, số lượt, các thanh 1–5 sao
  };
}
