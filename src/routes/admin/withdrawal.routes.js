/**
 * [B] Admin duyệt lệnh rút tiền của thợ (tiền đã trừ khỏi ví lúc thợ tạo lệnh; từ chối thì hoàn lại).
 *   GET  /api/admin/withdrawals              ?status=pending|completed|rejected&page&pageSize
 *   POST /api/admin/withdrawals/:id/approve  | /reject { note }
 */
import { Router } from 'express';
import { listAllWithdrawals, processWithdrawal } from '../../services/worker/finance.service.js';
import * as v from '../../utils/validate.js';

const router = Router();

router.get('/', async (req, res) => {
  const status = req.query.status ? v.oneOf(req.query.status, ['pending', 'completed', 'rejected'], 'trạng thái') : null;
  const p = v.paging(req.query, 10);
  res.json({ ...(await listAllWithdrawals({ status, ...p })), page: p.page, pageSize: p.pageSize });
});

router.post('/:id/approve', async (req, res) => {
  res.json(await processWithdrawal(v.id(req.params.id), req.user.id, true, v.text(req.body?.note, 'ghi chú', { max: 500, required: false })));
});

router.post('/:id/reject', async (req, res) => {
  res.json(await processWithdrawal(v.id(req.params.id), req.user.id, false, v.text(req.body?.note, 'lý do', { max: 500 })));
});

export default router;
