/**
 * Vòng điều phối chạy nền trong tiến trình API: cứ 2 giây chạy 1 nhịp.  [B]
 *
 * Mỗi nhịp:
 *   1. expireOffers   lời mời quá 60 giây chưa trả lời -> hết hạn (đơn được xét lại ngay)
 *   2. runRound       xét các đơn đang chờ theo thứ tự đặt: Lọc -> Chấm điểm -> mời thợ điểm cao nhất còn rảnh
 *   3. cancelOverdue  đơn chờ quá 15 phút mà chưa có thợ nhận -> huỷ, báo khách
 * Nhịp sau chỉ bắt đầu khi nhịp trước xong, nên các bước không chạy chồng lên nhau.
 */
import { settings } from '../../config/settings.js';
import { cancelOverdue, expireOffers, runRound } from './dispatch.service.js';

let timer = null;

async function tick() {
  try {
    await expireOffers();
    await runRound();
    await cancelOverdue();
  } catch (err) {
    console.error('[dispatcher] lỗi trong nhịp điều phối', err);
  } finally {
    if (timer) timer = setTimeout(tick, settings.dispatcherTickSeconds * 1000);
  }
}

export const dispatcher = {
  start() {
    if (timer) return;
    timer = setTimeout(tick, 500);
    console.log(`[dispatcher] bật, nhịp ${settings.dispatcherTickSeconds} giây`);
  },
  stop() {
    clearTimeout(timer);
    timer = null;
  },
};
