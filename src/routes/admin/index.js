import {Router} from 'express';

import { requireAdmin } from '../../middlewares/requireAdmin.js';

import authRoutes from './auth.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import userRoutes from './user.routes.js';
import workerRoutes from './worker.routes.js';
import categoryRoutes from './category.routes.js';
import serviceRoutes from './service.routes.js';
import orderRoutes from './order.routes.js';
import complaintRoutes from './complaint.routes.js';
import reportRoutes from './report.routes.js';
import withdrawalRoutes from './withdrawal.routes.js'; // [B] lịch sử rút tiền của thợ (chỉ xem)
import monitorRoutes from './monitor.routes.js';
import notificationRoutes from './notification.routes.js';
import financeRoutes from './finance.routes.js';

const router = Router();

router.use('/admin/auth', authRoutes);
router.use('/admin/dashboard', requireAdmin, dashboardRoutes)
router.use('/admin/users', requireAdmin, userRoutes);
router.use('/admin/workers', requireAdmin, workerRoutes);
router.use('/admin/categories', requireAdmin, categoryRoutes);
router.use('/admin/services', requireAdmin, serviceRoutes);
router.use('/admin/orders', requireAdmin, orderRoutes);
router.use('/admin/complaints', requireAdmin, complaintRoutes);
router.use('/admin/reports', requireAdmin, reportRoutes);
router.use('/admin/withdrawals', requireAdmin, withdrawalRoutes);
router.use('/admin/monitor', requireAdmin, monitorRoutes);
router.use('/admin/notifications', requireAdmin, notificationRoutes);
router.use('/admin/finance', requireAdmin, financeRoutes);

export default router;  