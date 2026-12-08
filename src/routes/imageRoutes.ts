// src/routes/imageRoutes.ts
import { Router } from 'express';
import { createMulter } from '../config/multer.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { createRateLimiter } from '../middleware/rateLimiter.js';
import { uploadProductImage, uploadMultipleProductImages } from '../controllers/imageController.js';

// Create conditional multer: products folder for local storage
const upload = createMulter(undefined, 'products');

const router = Router();

// Only signed-in students can upload, and not without limit (uploads cost
// ImageKit storage and bandwidth).
router.use(authMiddleware);
const uploadLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  max: 60,
  message: 'Too many image uploads. Please try again later.',
  keyGenerator: (req) => `image-upload:${(req as any).user?.student_id ?? req.ip ?? 'unknown'}`,
});

// POST: Upload single product image
router.post('/upload', uploadLimiter, upload.single('image'), uploadProductImage);

// POST: Upload multiple product images (up to 5)
router.post('/upload/multiple', uploadLimiter, upload.array('images', 5), uploadMultipleProductImages);

// The old DELETE /:filename and GET /info/:filename routes were removed: the
// app never used them, and with no record of who uploaded which image they let
// anyone delete or inspect any stored image. Listing images are removed with
// the listing, and account images with the account.

export default router;
