import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { createRateLimiter } from '../middleware/rateLimiter.js';
import {
  blockUser,
  createReport,
  listBlocks,
  listReports,
  resolveReport,
  unblockUser,
} from '../controllers/moderationController.js';

const router = Router();
router.use(authMiddleware);

const reportLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  max: 30,
  message: 'You have sent a lot of reports. Please try again later.',
  keyGenerator: (req) => `report:${(req as any).user?.student_id ?? req.ip ?? 'unknown'}`,
});

// Reports (anyone signed in) and the review queue (admin, checked in the controller)
router.post('/reports', reportLimiter, createReport);
router.get('/reports', listReports);
router.put('/reports/:id', resolveReport);

// Blocks
router.get('/blocks', listBlocks);
router.post('/blocks', blockUser);
router.delete('/blocks/:userId', unblockUser);

export default router;
