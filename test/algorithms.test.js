/** Kiểm chứng hàm điểm phù hợp (không cần DB). Cách chọn thợ theo thứ tự đặt được kiểm ở worker-flow.test.js. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptanceRate, completionRate, rankCandidates, smoothedStars } from '../src/algorithms/scoring.js';

test('hàm điểm: 5 tiêu chí đúng công thức (ví dụ trong docs/MATCHING.md = 0,788), xếp hạng ổn định', () => {
  // cách 2 km, 4,8 sao / 25 lượt, đã làm 10 đơn cùng nhóm, 30 ngày qua: nhận 5 lời mời (4 làm trọn, 1 tự huỷ), bỏ lỡ 2; hôm nay đã làm 1 đơn
  const c = {
    id: 1, distance_m: 2000, rating_avg: 4.8, rating_count: 25, jobs_in_category: 10,
    offers_kept: 4, offers_cancelled: 1, offers_missed: 2, jobs_today: 1,
  };
  const [s] = rankCandidates([c]);
  // sao làm mượt (5×4 + 25×4,8) / 30 = 4,6667 -> 0,9333; làm trọn (4+3)/(5+3) = 0,875
  // Tin cậy = 0,6 × 0,9333 + 0,4 × 0,875 = 0,91; Nhận đơn = (5+3)/(7+3) = 0,8
  const trust = 0.6 * (14 / 15) + 0.4 * (7 / 8);
  assert.ok(Math.abs(s.criteria.trust - 0.91) < 1e-12);
  const expect = 0.35 * 0.8 + 0.3 * trust + 0.15 * 0.5 + 0.1 * 0.8 + 0.1 * 0.8;
  assert.ok(Math.abs(s.score - expect) < 1e-12);
  assert.equal(Math.round(s.score * 1000) / 1000, 0.788);
  assert.equal(s.rank, 1);
  // bằng điểm thì thợ gần hơn rồi id nhỏ hơn đứng trước; điểm cao hơn một chút thì lên đầu
  const tie = rankCandidates([
    { ...c, id: 3 },
    { ...c, id: 2 },
    { ...c, id: 9, rating_avg: 4.8 + 1e-9 },
    { ...c, id: 1, distance_m: 2001 },
  ]);
  assert.deepEqual(tie.map((x) => x.id), [9, 2, 3, 1]);
  assert.deepEqual(tie.map((x) => x.rank), [1, 2, 3, 4]);
  // ngoài bán kính / số năm vượt trần / quá tải đều bị chặn về [0, 1]
  const [far] = rankCandidates([{ ...c, distance_m: 50_000, jobs_in_category: 400, jobs_today: 12 }]);
  assert.deepEqual([far.criteria.distance, far.criteria.experience, far.criteria.workload], [0, 1, 0]);
});

test('tiêu chí Nhận đơn: cộng 3 lần nhận "ảo" để làm mượt', () => {
  assert.equal(acceptanceRate(0, 0), 1); // thợ mới chưa có lời mời nào
  assert.equal(acceptanceRate(0, 1), 0.75); // bỏ lỡ 1 lần không tụt về 0
  assert.equal(acceptanceRate(5, 2), 0.8);
});

test('tiêu chí Tin cậy: thợ nhận rồi tự huỷ nhiều thì bị xếp sau thợ làm trọn đơn', () => {
  assert.equal(completionRate(0, 0), 1); // thợ mới
  assert.equal(completionRate(4, 1), 0.875);
  const base = { distance_m: 2000, rating_avg: 4.8, rating_count: 25, jobs_in_category: 10, offers_missed: 0, jobs_today: 0 };
  const ranked = rankCandidates([
    { ...base, id: 1, offers_kept: 7, offers_cancelled: 3 }, // nhận 10, tự huỷ 3
    { ...base, id: 2, offers_kept: 10, offers_cancelled: 0 }, // nhận 10, làm trọn cả 10
  ]);
  assert.deepEqual(ranked.map((x) => x.id), [2, 1]);
  assert.equal(ranked[0].criteria.acceptance, ranked[1].criteria.acceptance); // cùng tỷ lệ nhận đơn, chỉ khác Tin cậy
});

test('số sao làm mượt = coi như có sẵn 5 lượt đánh giá 4 sao', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);
  near(smoothedStars(0, 0), 4); // chưa có đánh giá
  near(smoothedStars(5, 1), 25 / 6); // 1 lượt 5 sao -> 4,17 sao, không nhảy lên 5
  near(smoothedStars(1, 1), 21 / 6); // 1 lượt 1 sao -> 3,5 sao, không dìm hẳn
  near(smoothedStars(4.8, 100), 500 / 105); // nhiều đánh giá -> gần số sao thật
  assert.ok(smoothedStars(5, 1) < smoothedStars(4.8, 100));
});
