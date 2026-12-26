/*
TÓM TẮT FILE finance.controller.js: nhận yêu cầu các API tiền + đánh giá của app thợ, kiểm tra đầu vào rồi gọi finance.service.js.
*/
/** App thợ: thu nhập, ví, rút tiền, đánh giá. */
import * as finance from '../../services/worker/finance.service.js';
import * as v from '../../utils/validate.js';

//Tổng thu nhập + biểu đồ (tab Thu nhập): GET /api/worker/earnings/summary?period=today|week|month -> earningsSummary
export const earningsSummary = async (req, res) => {
  const period = v.oneOf(req.query.period ?? 'week', ['today', 'week', 'month'], 'kỳ thống kê'); //kỳ trong địa chỉ (?period=...), không gửi thì 'week'; phải là today / week / month, sai thì 400
  res.json(await finance.earningsSummary(req.user.id, period)); //id thợ từ token -> gọi earningsSummary trong finance.service.js -> trả tổng + biểu đồ
};

//Thu nhập từng đơn (màn Thu nhập theo đơn): GET /api/worker/earnings?page=1 -> earningsHistory
export const earnings = async (req, res) => {
  const p = v.paging(req.query); //đọc page, pageSize -> tính offset
  res.json({ ...(await finance.earningsHistory(req.user.id, p)), page: p.page, pageSize: p.pageSize }); //gọi earningsHistory trong finance.service.js -> trả { items, total } kèm số trang
};

//Ví (số dư, mức rút tối thiểu, ngân hàng): GET /api/worker/wallet -> wallet
export const wallet = async (req, res) => res.json(await finance.wallet(req.user.id)); //id thợ từ token -> gọi wallet trong finance.service.js -> trả { balance, min_withdrawal, bank_account }

//Lịch sử ví: ?kind=all (Toàn bộ) | in (Tiền vào) | out (Tiền rút)
export const transactions = async (req, res) => {
  const kind = v.oneOf(req.query.kind ?? 'all', ['all', 'in', 'out'], 'loại giao dịch'); //bộ lọc tab, không gửi thì 'all'; sai giá trị thì 400
  const p = v.paging(req.query, 30); //đọc page -> tính offset, mỗi trang mặc định 30 dòng
  res.json({ ...(await finance.transactions(req.user.id, { kind, ...p })), page: p.page, pageSize: p.pageSize }); //gọi transactions trong finance.service.js -> trả các dòng sổ ví kèm số trang
};

//Rút tiền (màn Rút tiền): POST /api/worker/wallet/withdrawals { amount } -> createWithdrawal
//v.int chỉ chặn số rác (1đ – 100 triệu); mức tối thiểu 50.000đ và số dư do createWithdrawal kiểm tra
export const withdraw = async (req, res) => {
  const amount = v.int(req.body?.amount, 'số tiền', { min: 1, max: 100_000_000 }); //số tiền app gửi phải là số nguyên 1đ–100 triệu, sai thì 400
  res.status(201).json(await finance.createWithdrawal(req.user.id, amount)); //gọi createWithdrawal trong finance.service.js -> trả lần rút vừa tạo, mã 201
};

//Đánh giá của khách (màn Đánh giá): GET /api/worker/reviews?rating=5&page=1 -> reviews
export const reviews = async (req, res) => {
  const rating = req.query.rating ? v.int(req.query.rating, 'số sao', { min: 1, max: 5 }) : null; //có ?rating= thì phải là 1–5 (lọc theo số sao), không có thì null = lấy hết
  const p = v.paging(req.query); //đọc page, pageSize -> tính offset
  res.json({ ...(await finance.reviews(req.user.id, rating, p)), page: p.page, pageSize: p.pageSize }); //gọi reviews trong finance.service.js -> trả danh sách + phần tổng kết sao, kèm số trang
};

