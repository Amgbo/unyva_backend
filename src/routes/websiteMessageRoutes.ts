import { Router } from 'express';
import { createRateLimiter } from '../middleware/rateLimiter.js';
import { submitWebsiteMessage } from '../controllers/websiteMessageController.js';

const router = Router();

// At most 5 messages per visitor every 10 minutes, to keep spam out of the inbox.
const contactLimiter = createRateLimiter({
  windowMs: 10 * 60_000,
  max: 5,
  message: 'Too many messages. Please wait a few minutes and try again.',
  keyGenerator: (req) => `contact:${req.ip || 'unknown'}`,
});

// POST /api/contact - contact forms on the company website
router.post('/contact', contactLimiter, submitWebsiteMessage);

export { router as websiteMessageRouter };
