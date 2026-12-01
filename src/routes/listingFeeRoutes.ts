import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware.js';
import {
  getListingFeeAdminPayments,
  getListingFeeAdminSummary,
  getListingPaymentStatus,
  getListingQuota,
  initializeListingFee,
  listingFeeCallback,
} from '../controllers/listingFeeController.js';

const router = Router();

// Paystack redirects the seller's browser here after checkout; no app token is available.
router.get('/callback', listingFeeCallback);

router.get('/quota', authMiddleware, getListingQuota);
router.post('/initialize', authMiddleware, initializeListingFee);
router.get('/status/:reference', authMiddleware, getListingPaymentStatus);

router.get('/admin/summary', authMiddleware, getListingFeeAdminSummary);
router.get('/admin/payments', authMiddleware, getListingFeeAdminPayments);

export default router;
