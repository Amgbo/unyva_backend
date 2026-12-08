import { Router } from 'express';
import { createMulter } from '../config/multer.js';
import {
  registerStep1,
  completeRegistration,
  verifyEmail,
  loginStudent,
  getStudentProfile,
  getStudentProfileById,
  updateStudentProfile,
  deleteAccount,
} from '../controllers/studentController.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { createRateLimiter } from '../middleware/rateLimiter.js';
import { forgotPassword, getResetOptions, resetPasswordWithCode } from '../controllers/passwordResetController.js';
import { DealController } from '../controllers/dealController.js';
import { SellerReviewController } from '../controllers/sellerReviewController.js';
import { FollowController } from '../controllers/followController.js';
import { ThroneController } from '../controllers/throneController.js';

const router = Router();

// Create conditional multer instance: profile_picture -> profiles, id_card -> idcards
const upload = createMulter({ profile_picture: 'profiles', id_card: 'idcards' }, 'profiles');

// ---- Rate limits ----
// Many students share one public IP on campus Wi-Fi, so per-IP limits are
// generous; the real protection against password guessing is per account.
const minutes = (n: number) => n * 60_000;
const bodyId = (req: any) => String(req.body?.student_id ?? req.body?.identifier ?? '').trim().toLowerCase();

const loginPerAccount = createRateLimiter({
  windowMs: minutes(15),
  max: 10,
  message: 'Too many login attempts for this account. Wait 15 minutes or reset your password.',
  keyGenerator: (req) => `login-account:${bodyId(req) || req.ip}`,
});
const loginPerIp = createRateLimiter({
  windowMs: minutes(15),
  max: 300,
  message: 'Too many login attempts from this network. Please try again shortly.',
  keyGenerator: (req) => `login-ip:${req.ip ?? 'unknown'}`,
});
const registerPerIp = createRateLimiter({
  windowMs: minutes(60),
  max: 60,
  message: 'Too many sign-up attempts from this network. Please try again later.',
  keyGenerator: (req) => `register-ip:${req.ip ?? 'unknown'}`,
});
const forgotPerIp = createRateLimiter({
  windowMs: minutes(15),
  max: 30,
  message: 'Too many reset requests. Please try again later.',
  keyGenerator: (req) => `forgot-ip:${req.ip ?? 'unknown'}`,
});
const resetPerAccount = createRateLimiter({
  windowMs: minutes(15),
  max: 10,
  message: 'Too many attempts. Request a new code and try again later.',
  keyGenerator: (req) => `reset-account:${bodyId(req) || req.ip}`,
});

// Step 1: Basic registration
router.post('/register-step1', registerPerIp, registerStep1);

// Complete registration: Single step with all data
router.post('/complete-registration', registerPerIp, upload.fields([
  { name: 'profile_picture', maxCount: 1 },
  { name: 'id_card', maxCount: 1 },
]), completeRegistration);

// Email verification
router.get('/verify-email', verifyEmail);

// Login
router.post('/login', loginPerIp, loginPerAccount, loginStudent);

// Forgot password: a 6-digit code by text (Arkesel) or email, then a new password
router.get('/forgot-password/options', getResetOptions);
router.post('/forgot-password', forgotPerIp, forgotPassword);
router.post('/reset-password', forgotPerIp, resetPerAccount, resetPasswordWithCode);

// Get logged-in student profile (protected)
router.get('/profile', authMiddleware, getStudentProfile);

// Get student profile by ID (public, but limited info)
router.get('/profile/:studentId', getStudentProfileById);

// Update student profile (protected)
router.put('/profile', authMiddleware, upload.any(), updateStudentProfile);

// Delete account (protected)
router.delete('/delete-account', authMiddleware, deleteAccount);
// Follow routes
router.post('/follow', authMiddleware, FollowController.followUser);
router.post('/unfollow', authMiddleware, FollowController.unfollowUser);
router.get('/:userId/following', FollowController.getFollowing);
router.get('/:userId/followers', FollowController.getFollowers);
router.get('/:userId/follow-stats', authMiddleware, FollowController.getFollowStats);
router.get('/:userId/is-following', authMiddleware, FollowController.isFollowing);
router.get('/mutual-follows', authMiddleware, FollowController.getMutualFollows);
router.get('/leaderboard/most-followed', FollowController.getMostFollowedLeaderboard);
router.get('/leaderboard/top-sellers', FollowController.getTopSellersLeaderboard);
router.get('/leaderboard/highest-rated', FollowController.getHighestRatedLeaderboard);

// Seller review routes
router.post('/reviews', authMiddleware, SellerReviewController.createReview);
router.get('/:sellerId/reviews', SellerReviewController.getSellerReviews);
router.put('/reviews/:id', authMiddleware, SellerReviewController.updateReview);
router.delete('/reviews/:id', authMiddleware, SellerReviewController.deleteReview);
router.get('/deals/:dealId/can-review', authMiddleware, SellerReviewController.canUserReviewDeal);

// Get student profile by studentId directly (fallback for /api/students/:studentId)
router.get('/:studentId', getStudentProfileById);

export { router as studentRouter };
