/*
TÓM TẮT FILE time.js: tính mốc đầu ngày / đầu tuần (thứ 2) / đầu tháng theo GIỜ VIỆT NAM cho thống kê thu nhập (finance.service.js)
và Trang chủ. Máy chủ có thể chạy giờ UTC nên phải cộng 7 tiếng (VN) trước khi cắt ngày. HẠ TẦNG, không cần học từng dòng.
*/
/** Mốc thời gian theo giờ Việt Nam (UTC+7, không có giờ mùa hè) cho thống kê thu nhập. */
const VN = 7 * 3600_000; //7 tiếng tính bằng mili giây (giờ VN = UTC + 7)
const DAY = 86_400_000; //1 ngày tính bằng mili giây

export const vnDayStart = (t = Date.now()) => { //0h của ngày chứa thời điểm t (mặc định bây giờ), theo giờ VN
  const v = new Date(t + VN); //đổi sang giờ VN
  v.setUTCHours(0, 0, 0, 0); //cắt về 0h
  return v.getTime() - VN; //đổi ngược về mốc thật để so với CSDL
};

/** Thứ 2 đầu tuần */
export const vnWeekStart = (t = Date.now()) => { //0h thứ 2 của tuần chứa t
  const day = vnDayStart(t); //0h hôm đó
  const dow = (new Date(day + VN).getUTCDay() + 6) % 7; // 0 = Thứ 2
  return day - dow * DAY; //lùi về thứ 2 (VD hôm nay thứ 6 -> dow = 4 -> lùi 4 ngày)
};

export const vnMonthStart = (t = Date.now(), addMonths = 0) => { //0h ngày 1 của tháng chứa t; addMonths = 1 thì ra ngày 1 tháng sau
  const v = new Date(t + VN); //đổi sang giờ VN
  return Date.UTC(v.getUTCFullYear(), v.getUTCMonth() + addMonths, 1) - VN; //ngày 1 của tháng (cộng thêm addMonths) rồi đổi về mốc thật
};

/** "YYYY-MM-DD" theo ngày VN */
export const vnKey = (t) => new Date(t + VN).toISOString().slice(0, 10);

/** Thứ trong tuần theo giờ VN: 0 = Thứ 2 ... 6 = Chủ nhật */
export const vnWeekday = (t) => (new Date(t + VN).getUTCDay() + 6) % 7;

export const vnDayOfMonth = (t) => new Date(t + VN).getUTCDate(); //ngày trong tháng theo giờ VN, VD 25

export { DAY }; //cho file khác dùng hằng DAY
