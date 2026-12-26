/**
 * Vòng ghép thợ chạy nền trong backend: cứ 2 giây chạy 1 nhịp.
 *
 * Mỗi nhịp:
 *   1. expireOffers   lời mời quá 60 giây chưa trả lời -> hết hạn (đơn được xét lại ngay)
 *   2. runRound       xét các đơn đang chờ theo thứ tự đặt: lọc -> chấm điểm -> mời thợ điểm cao nhất còn rảnh
 *   3. cancelOverdue  đơn chờ quá 15 phút mà chưa có thợ nhận -> huỷ, báo khách
 * Nhịp sau chỉ bắt đầu khi nhịp trước xong, nên các bước không chạy chồng lên nhau.
 */
import { settings } from '../../config/settings.js';
import { cancelOverdue, expireOffers, runRound } from './dispatch.service.js';

let timer = null; //hẹn giờ của nhịp kế tiếp; null = vòng ghép đang tắt

async function tick() { //1 nhịp ghép, chạy mỗi 2 giây (không ai bấm gì)
  try { //chạy 3 bước theo thứ tự:
    await expireOffers(); //1. dispatch.service.js: lời mời quá 60 giây chưa trả lời -> SỬA order_offers.status = 'expired', báo app thợ đóng cửa sổ lời mời
    await runRound(); //2. dispatch.service.js: ghép: lấy đơn chờ -> lọc thợ -> chấm điểm -> gửi lời mời cho thợ điểm cao nhất
    await cancelOverdue(); //3. dispatch.service.js: đơn chờ thợ quá 15 phút -> huỷ đơn, báo khách
  } catch (err) { //(phòng hờ, không cần học) một bước lỗi thì ghi lỗi ra màn hình máy chủ, nhịp sau vẫn chạy tiếp
    console.error('[dispatcher] lỗi trong nhịp điều phối', err); //ghi lỗi ra cửa sổ chạy backend
  } finally { //dù lỗi hay không, cuối nhịp luôn hẹn nhịp sau:
    if (timer) timer = setTimeout(tick, settings.dispatcherTickSeconds * 1000); //Nhịp này chạy xong thì hẹn 2 × 1000 mili giây, tức 2 giây sau, để chạy nhịp tiếp theo (số 2 khai báo ở config/settings.js: DISPATCHER_TICK_SECONDS, mặc định 2)
  }
}

export const dispatcher = { //server.js gọi dispatcher.start() lúc khởi động (nếu settings.dispatcherEnabled) và dispatcher.stop() lúc tắt
  start() { //bật vòng ghép:
    if (timer) return; //đang chạy rồi thì thôi
    timer = setTimeout(tick, 500); //nhịp đầu tiên chạy sau 0,5 giây
    console.log(`[dispatcher] bật, nhịp ${settings.dispatcherTickSeconds} giây`); //in "[dispatcher] bật, nhịp 2 giây" ra cửa sổ backend
  },
  stop() { //tắt vòng ghép:
    clearTimeout(timer); //huỷ nhịp đã hẹn
    timer = null; //đánh dấu đã tắt (finally của tick thấy null thì không hẹn nữa)
  },
};
