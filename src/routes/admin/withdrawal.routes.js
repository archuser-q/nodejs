/**
 * [B] Lịch sử rút tiền của thợ (web admin chỉ xem). Thợ rút là thành công ngay (giả lập chuyển khoản), không cần admin duyệt.
 *   GET /api/admin/withdrawals ?page&pageSize
 */
import { Router } from 'express';
import { listAllWithdrawals } from '../../services/worker/finance.service.js';
import * as v from '../../utils/validate.js';

const router = Router();

router.get('/', async (req, res) => {
  const p = v.paging(req.query, 10);
  res.json({ ...(await listAllWithdrawals(p)), page: p.page, pageSize: p.pageSize });
});

export default router;
