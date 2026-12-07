import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware.js';
import {
  getDeliveryCodes,
  generateDeliveryCodes,
  revokeDeliveryCode
} from '../controllers/adminController.js';
import {
  listWebsiteMessagesAdmin,
  updateWebsiteMessageStatusAdmin,
} from '../controllers/websiteMessageController.js';

const router = Router();

// Apply authentication to all admin routes
router.use(authMiddleware);

// Delivery Code Management Routes (Admin only)

// GET /api/admin/delivery-codes - Get all delivery codes
router.get('/delivery-codes', getDeliveryCodes);

// POST /api/admin/delivery-codes/generate - Generate new delivery codes
router.post('/delivery-codes/generate', generateDeliveryCodes);

// DELETE /api/admin/delivery-codes/:code - Revoke a delivery code
router.delete('/delivery-codes/:code', revokeDeliveryCode);

// Website contact-form messages (from the company website, unyva_website)

// GET /api/admin/website-messages - All messages, newest first
router.get('/website-messages', listWebsiteMessagesAdmin);

// PUT /api/admin/website-messages/:id/status - Mark as new / read / replied / archived
router.put('/website-messages/:id/status', updateWebsiteMessageStatusAdmin);

export { router as adminRouter };
