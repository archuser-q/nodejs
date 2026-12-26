/**
 * Bước 2 của ghép cặp: chấm "điểm phù hợp" cho từng thợ với 1 đơn (chỉ tính toán, không đọc CSDL).
 *
 *   S = 0,35·Khoảng cách + 0,30·Tin cậy + 0,15·Kinh nghiệm + 0,10·Nhận đơn + 0,10·Đơn hôm nay
 *   mỗi tiêu chí thuộc [0, 1], tổng trọng số = 1  =>  S thuộc [0, 1]
 *
 *   Khoảng cách = 1 − d / R                 d = khoảng cách thợ – nhà khách (PostGIS), R = bán kính 10 km
 *   Tin cậy     = 0,6 · R̄ / 5 + 0,4 · làm trọn
 *       R̄       = (5 × 4 + tổng số sao) / (5 + số lượt đánh giá)   coi như thợ nào cũng có sẵn 5 lượt 4 sao,
 *                 để thợ mới có 1 lượt 5 sao không vượt thợ cũ nhiều đánh giá tốt
 *       làm trọn = (giữ + 3) / (giữ + tự huỷ + 3)   đơn thợ đã nhận trong 30 ngày, +3 để thợ mới không bị 0
 *   Kinh nghiệm = min(số đơn đã hoàn thành cùng nhóm dịch vụ, 20) / 20
 *   Nhận đơn    = (nhận + 3) / (nhận + bỏ lỡ + 3)   lời mời trong 30 ngày; bỏ lỡ = bấm bỏ qua hoặc hết giờ
 *   Đơn hôm nay = 1 − min(số đơn hôm nay, 5) / 5    ưu tiên thợ hôm nay làm ít đơn
 */
/*
 * ĐỌC THEO THỨ TỰ (từ dưới lên):
 *   1. rankCandidates (cuối file)  CẦN HỌC: chấm điểm từng thợ rồi xếp điểm cao trước
 *   2. scoreCandidate              CẦN HỌC: S = tổng (trọng số × tiêu chí)
 *   3. criteriaOf                  CẦN HỌC: 5 tiêu chí, mỗi cái từ 0 đến 1
 *   4. Các hàm nhỏ ở giữa (smoothedStars, smoothedRate, ...) chỉ cần nhớ ý: cộng thêm lượt "ảo"
 *      để thợ mới không bị 0 điểm, cũng không vượt thợ cũ chỉ nhờ 1 lượt đánh giá tốt
 * DÙNG Ở: runRound trong services/matching/dispatch.service.js gọi rankCandidates(findCandidates(...))
 * CSDL: không đọc, không ghi (số liệu đã do findCandidates lấy sẵn)
 */
export const RADIUS_KM = 10; // bán kính tìm thợ
export const WEIGHTS = Object.freeze({ distance: 0.35, trust: 0.3, experience: 0.15, acceptance: 0.1, workload: 0.1 });
const TRUST_STARS_PART = 0.6; // trong Tin cậy: 60 % số sao, 40 % làm trọn đơn

const RATING_PRIOR_COUNT = 5; // số lượt đánh giá "ảo"
const RATING_PRIOR_STARS = 4; // mỗi lượt ảo 4 sao
const RATE_PRIOR = 3; // số lần "ảo" khi tính tỷ lệ (nhận đơn, làm trọn)
const MAX_EXPERIENCE_JOBS = 20; // làm 20 đơn cùng nhóm là đủ điểm kinh nghiệm
const MAX_JOBS_PER_DAY = 5; //5 đơn trong ngày trở lên thì tiêu chí Đơn hôm nay = 0

const clamp = (v) => Math.max(0, Math.min(1, v)); //ép giá trị vào khoảng [0, 1]: nhỏ hơn 0 thì lấy 0, lớn hơn 1 thì lấy 1 (không cần học)

// ----- Các hàm nhỏ: chi tiết công thức, chỉ cần nhớ ý "cộng lượt ảo" (không cần học từng dòng) -----

/** Số sao trung bình đã làm mượt */
export const smoothedStars = (ratingAvg, ratingCount) => { //ví dụ thợ mới chưa có đánh giá -> (5×4 + 0) / 5 = 4 sao; thợ mới có 1 lượt 5 sao -> (20 + 5) / 6 ≈ 4,17 sao
  const n = Number(ratingCount) || 0;
  return (RATING_PRIOR_COUNT * RATING_PRIOR_STARS + (Number(ratingAvg) || 0) * n) / (RATING_PRIOR_COUNT + n);
};

/** Tỷ lệ đã làm mượt: (được + 3) / (được + không được + 3) */
const smoothedRate = (good, bad) => (good + RATE_PRIOR) / (good + bad + RATE_PRIOR); //ví dụ thợ mới 0 được, 0 không được -> 3/3 = 1; nhận 7, bỏ lỡ 2 -> 10/12 ≈ 0,83

/** Tỷ lệ nhận đơn (taken = nhận, missed = bỏ qua + hết giờ) */
export const acceptanceRate = (taken, missed) => smoothedRate(taken, missed);

/** Tỷ lệ làm trọn đơn (kept = nhận và không tự huỷ, cancelled = nhận rồi tự huỷ) */
export const completionRate = (kept, cancelled) => smoothedRate(kept, cancelled);

/** Tin cậy = 0,6 · sao làm mượt / 5 + 0,4 · làm trọn */
export const trustOf = (c) => //ví dụ thợ mới: 0,6 × 4/5 + 0,4 × 1 = 0,88
  TRUST_STARS_PART * (smoothedStars(c.rating_avg, c.rating_count) / 5) +
  (1 - TRUST_STARS_PART) * completionRate(c.offers_kept, c.offers_cancelled);

// ----- CẦN HỌC từ đây xuống -----

/**
 * 5 tiêu chí đã đưa về [0, 1] của 1 ứng viên.
 * candidate: { distance_m, rating_avg, rating_count, jobs_in_category,
 *              offers_kept, offers_cancelled, offers_missed, jobs_today }   (số lời mời: 30 ngày gần nhất)
 */
export const criteriaOf = (c) => ({ //đổi số liệu 1 thợ thành 5 tiêu chí từ 0 đến 1 (càng gần 1 càng tốt); ví dụ ghi cho thợ mới cách khách 608 m
  distance: clamp(1 - c.distance_m / (RADIUS_KM * 1000)), //Khoảng cách: càng gần càng cao · 1 − 608 / 10000 ≈ 0,94
  trust: clamp(trustOf(c)), //Tin cậy: số sao + tỉ lệ làm trọn đơn (hàm trustOf ở trên) · thợ mới 0,88
  experience: clamp(c.jobs_in_category / MAX_EXPERIENCE_JOBS), //Kinh nghiệm: số đơn đã xong cùng nhóm dịch vụ / 20 · thợ mới 0 / 20 = 0
  acceptance: clamp(acceptanceRate(c.offers_kept + c.offers_cancelled, c.offers_missed)), //Nhận đơn: tỉ lệ nhận lời mời trong 30 ngày · thợ mới chưa bỏ lỡ = 1
  workload: clamp(1 - c.jobs_today / MAX_JOBS_PER_DAY), //Đơn hôm nay: làm càng ít càng cao, để chia đều việc · 0 đơn = 1
});

/** Điểm phù hợp S = tổng (trọng số × tiêu chí) */
export const scoreCandidate = (candidate) => { //nhận 1 thợ (kèm số liệu từ findCandidates), trả về thợ đó + điểm S
  const criteria = criteriaOf(candidate); //1. lấy 5 tiêu chí (hàm criteriaOf ngay trên)
  const score = Object.keys(WEIGHTS).reduce((s, k) => s + WEIGHTS[k] * criteria[k], 0); //2. S = 0,35·khoảng cách + 0,30·tin cậy + 0,15·kinh nghiệm + 0,10·nhận đơn + 0,10·đơn hôm nay · thợ mới ≈ 0,79
  return { ...candidate, criteria, score }; //3. trả lại thợ đó, gắn thêm 5 tiêu chí và điểm S
};

/** Chấm điểm rồi sắp xếp điểm cao trước. Bằng điểm thì thợ gần hơn đứng trước, rồi id nhỏ hơn */
export const rankCandidates = (candidates) => //nhận danh sách thợ đã lọc (findCandidates), trả về danh sách đã xếp hạng
  candidates
    .map(scoreCandidate) //1. chấm điểm S cho từng thợ (scoreCandidate ở trên)
    .sort((a, b) => b.score - a.score || a.distance_m - b.distance_m || Number(a.id) - Number(b.id)); //2. xếp: điểm cao trước; bằng điểm thì thợ gần hơn trước; vẫn bằng thì id nhỏ hơn trước
