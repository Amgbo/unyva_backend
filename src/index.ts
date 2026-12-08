// src/index.ts
import dotenv from 'dotenv';
dotenv.config();

import cors from 'cors';
import express, { Request, Response } from 'express';
import path, { dirname } from 'path';
import { fileURLToPath } from 'url';
import { pool } from './db.js';
import { initializeDatabase } from './database-init.js';

import cartRoutes from "./routes/cartRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import imageRoutes from "./routes/imageRoutes.js";
import categoryRoutes from "./routes/categoryRoutes.js";
import universityHallRoutes from './routes/universityHallRoutes.js';
import { studentRouter as studentRoutes } from './routes/studentroutes.js';
import homeRoutes from './routes/homeRoutes.js';
import { adminRouter as adminRoutes } from './routes/adminRoutes.js';
import serviceRoutes from './routes/serviceRoutes.js';
import deliveryRoutes from './routes/deliveryRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import reviewRoutes from './routes/reviewRoutes.js';
import { announcementRouter as announcementRoutes } from './routes/announcementRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import openProductRoutes from './routes/openProductRoutes.js';
import hotspotRoutes from './routes/hotspotRoutes.js';
import { isHotspotEnabled } from './config/features.js';
import { hotspotFeatureGuard } from './middleware/hotspotFeatureGuard.js';
import { startCoverageJob, stopCoverageJob } from './services/hotspot/coverageJob.js';
import { startAsnDatabaseUpdates, stopAsnDatabaseUpdates } from './services/hotspot/asnDatabase.js';
import { reloadAsnReader } from './services/hotspot/asnLookup.js';
import { deleteAccountRouter } from './routes/deleteAccountRoutes.js';
import { websiteMessageRouter } from './routes/websiteMessageRoutes.js';
import messageRoutes from './routes/messageRoutes.js';
import behaviorRoutes from './routes/behaviorRoutes.js';
import recommendationRoutes from './routes/recommendationRoutes.js';
import dealRoutes from './routes/dealRoutes.js';
import throneRoutes from './routes/throneRoutes.js';
import leaderboardRoutes from './routes/leaderboardRoutes.js';
import listingFeeRoutes from './routes/listingFeeRoutes.js';
import { foundItemsRouter } from './routes/foundItemsRoutes.js';
import { notificationService } from './services/notificationService.js';
import { companionRoutes } from './routes/companion/companionRoutes.js';
import downloadRoutes from './routes/downloadRoutes.js';
import campusTodayRoutes from './routes/campusTodayRoutes.js';
import { errorSanitizer } from './middleware/errorSanitizer.js';
import { assertAuthConfig } from './config/auth.js';
import moderationRoutes from './routes/moderationRoutes.js';
import { startThroneJob, stopThroneJob } from './services/throneJob.js';




// Initialize app
const app = express();
const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || '0.0.0.0'; // Listen on all interfaces

// Ensure req.protocol/host respect reverse proxy headers in production deployments.
app.set('trust proxy', 1);

// Server variable to be used in signal handlers
let server: any;
let notificationCleanupInterval: ReturnType<typeof setInterval> | null = null;
let isShuttingDown = false;

// -------------------- Security headers --------------------
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// -------------------- CORS --------------------
// The mobile app sends no Origin header, so CORS never affects it. Browsers
// may call the API only from:
//   - this server's own pages (payment page, account-deletion form),
//   - origins listed in ALLOWED_ORIGINS (comma-separated, e.g. the company website),
//   - anywhere, when NODE_ENV is development/test and ALLOWED_ORIGINS is empty.
// Other origins get no CORS headers, so the browser blocks the response.
const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const corsOpenForDevelopment =
  configuredOrigins.length === 0 && ['development', 'test'].includes(process.env.NODE_ENV ?? '');

app.use(
  cors<Request>((req, callback) => {
    const origin = req.header('Origin');
    const sameHost = Boolean(origin) && origin === `${req.protocol}://${req.get('host')}`;
    const allowed = Boolean(origin) && (sameHost || corsOpenForDevelopment || configuredOrigins.includes(origin!));
    callback(null, { origin: allowed ? origin : false, credentials: true });
  })
);

// ESM-friendly __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Middleware
// NOTE: Register payment routes before body parsers so webhook raw body middleware
// (express.raw) can access the original request bytes for signature verification.
app.use('/api/payments', paymentRoutes);

// Register web payment page routes at subpath to avoid routing conflicts
import webPaymentPageRoutes from './controllers/webPaymentPage.js';
app.use('/api/payments/external', webPaymentPageRoutes);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files statically (local storage only; production uses ImageKit).
// Student ID cards are never served publicly.
app.use('/uploads/idcards', (_req: Request, res: Response) => {
  res.sendStatus(404);
});
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Serve backend-owned app logo used by download page
app.get('/unyva-logo.png', (_: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../web-payment/unyva-logo.png'));
});

// Payment routes (registered above so webhook raw body middleware works correctly)

// Routes
app.use("/api/products", productRoutes);
app.use("/api/images", imageRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/university', universityHallRoutes);
app.use('/api/students', studentRoutes);
console.log('✅ Student routes registered at /api/students');
app.use('/api/home', homeRoutes);
app.use("/api/cart", cartRoutes);
app.use('/api/companion', companionRoutes);
app.use('/api/download', downloadRoutes);
app.use('/api/admin', adminRoutes);

app.use('/api/services', serviceRoutes);
app.use('/api/deliveries', deliveryRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/campus-today', campusTodayRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api', openProductRoutes);
app.use('/api', deleteAccountRouter);
app.use('/api', websiteMessageRouter); // POST /api/contact (company website forms)
app.use('/api/messages', messageRoutes);
app.use('/api/behavior', behaviorRoutes);
app.use('/api/recommendations', recommendationRoutes);
app.use('/api/deals', dealRoutes);
app.use('/api/thrones', throneRoutes);
app.use('/api/leaderboard', leaderboardRoutes);
app.use('/api/listing-fees', listingFeeRoutes);
app.use('/api/found-items', foundItemsRouter);
app.use('/api/moderation', moderationRoutes); // reports and blocks
console.log('✅ Found Items routes registered at /api/found-items');

const hotspotActive = isHotspotEnabled();
console.log(`📡 Hotspot feature status: ${hotspotActive ? 'ENABLED' : 'DISABLED (Protected via hotspotFeatureGuard)'}`);

// Hotspot requests carry positions, so they are not logged.
app.use('/api/hotspot', hotspotFeatureGuard);
app.use('/api/hotspot', hotspotRoutes);
console.log('✅ Hotspot routes registered at /api/hotspot (guarded by hotspotFeatureGuard)');









console.log('✅ Admin routes registered at /api/admin');
console.log('✅ Throne routes registered at /api/thrones');
console.log('✅ Leaderboard routes registered at /api/leaderboard');
console.log('✅ Delivery routes registered at /api/deliveries');
console.log('✅ Order routes registered at /api/orders');
console.log('✅ Review routes registered at /api/reviews');
console.log('✅ Announcement routes registered at /api/announcements');
console.log('✅ Notification routes registered at /api/notifications');
console.log('✅ Open product routes registered at /api');

// Root sanity check
app.get('/', (_: Request, res: Response) => {
  res.send('🚀 Unyva backend is running!');
});

// Serve delete account HTML page
app.get('/delete-account.html', (_: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../web-payment/delete-account.html'));
});

// Serve privacy policy HTML page
app.get('/privacy-policy.html', (_: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../web-payment/privacy-policy.html'));
});

// Serve payment success page
app.get('/payment-success', (_: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../web-payment/payment-success.html'));
});

// Test route
app.get('/api/test', (_: Request, res: Response) => {
  res.send('✅ Backend is working');
});

// Global sanitized error handling middleware (must be last)
app.use(errorSanitizer);

// Initialize database and start server
(async () => {
  try {
    console.log('🚀 Starting Unyva backend server...');

    // Refuse to run with a missing or placeholder login secret.
    assertAuthConfig();

    // Initialize database tables
    console.log('📊 Initializing database...');
    await initializeDatabase();
    console.log('✅ Database initialization completed');

// Start server
    server = app.listen(PORT, HOST, () => {
      console.log(` Server running at http://${HOST}:${PORT}`);
      console.log(` Server also accessible at http://localhost:${PORT}`);
      console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);

      // Start notification cleanup job (daily)
      notificationCleanupInterval = setInterval(async () => {
        try {
          await notificationService.cleanupOldNotifications(90);
        } catch (error) {
          console.error('Error in notification cleanup job:', error);
        }
      }, 24 * 60 * 60 * 1000); // Run daily

      // Award last week's thrones automatically (checks hourly, runs once a week).
      startThroneJob();

      // Rebuild the Hotspot coverage map every few minutes (only when enabled).
      if (isHotspotEnabled()) {
        startCoverageJob();
        // Download / refresh the DB-IP ASN database used to detect iPhone carriers.
        startAsnDatabaseUpdates(reloadAsnReader);
      }
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
})();

// Graceful shutdown
const shutdown = async (signal: 'SIGTERM' | 'SIGINT') => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  console.log(`${signal} signal received: closing HTTP server`);

  if (notificationCleanupInterval) {
    clearInterval(notificationCleanupInterval);
    notificationCleanupInterval = null;
  }
  stopCoverageJob();
  stopAsnDatabaseUpdates();
  stopThroneJob();

  if (!server) {
    await pool.end();
    return;
  }

  server.close(async () => {
    console.log('HTTP server closed');
    await pool.end();
  });
};

process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.error('❌ Uncaught Exception:', err);
  if (process.env.NODE_ENV === 'production') process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
  if (process.env.NODE_ENV === 'production') process.exit(1);
});
