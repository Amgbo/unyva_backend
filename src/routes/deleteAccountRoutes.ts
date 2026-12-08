import { Router } from 'express';
import { submitDeleteAccountRequest } from '../controllers/deleteAccountController.js';
import { getDeleteAccountRequestsAdmin, updateDeleteAccountRequestAdmin } from '../controllers/adminController.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { createRateLimiter } from '../middleware/rateLimiter.js';

const router = Router();

// The public website form: a few requests per hour per IP is plenty.
const deletionRequestLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  max: 5,
  message: 'Too many requests. Please try again later.',
  keyGenerator: (req) => `delete-request:${req.ip ?? 'unknown'}`,
});

// POST /api/delete-account - Submit account deletion request (website form, no login)
router.post('/delete-account', deletionRequestLimiter, submitDeleteAccountRequest);

// Admin only (the controller also checks the admin account).
// GET /api/admin/delete-account-requests
router.get('/admin/delete-account-requests', authMiddleware, getDeleteAccountRequestsAdmin);

// PUT /api/admin/delete-account-requests/:id/status - approving deletes the account
router.put('/admin/delete-account-requests/:id/status', authMiddleware, updateDeleteAccountRequestAdmin);

export { router as deleteAccountRouter };
