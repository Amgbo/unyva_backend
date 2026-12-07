import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { hotspotFeatureGuard } from '../middleware/hotspotFeatureGuard.js';
import { createRateLimiter, hotspotLimiter } from '../middleware/rateLimiter.js';
import {
  getPublicConfig,
  getCampuses,
  getCampusByCode,
  getBuildingsByCampus,
  getFloorsByBuilding,
  getRoomsByFloor,
  getCarriers,
  detectCarrier,
  submitMeasurements,
  getMeasurements,
  getNearbyCoverage,
  getCoverageCells,
  getCarrierAnalytics,
  getPlace,
} from '../controllers/hotspotController.js';

const router = Router();

// Reject every Hotspot request with 503 while the feature is switched off.
router.use(hotspotFeatureGuard);

// General limit per IP for all Hotspot endpoints.
router.use(hotspotLimiter);

// Uploads: at most 10 batches a minute per user (on top of the hourly quotas).
const uploadLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  message: 'Too many uploads, please wait a moment.',
  keyGenerator: (req) => `hotspot-upload:${(req as any).user?.student_id ?? req.ip ?? 'unknown'}`,
});

// ==================== PUBLIC ====================

router.get('/config', getPublicConfig);

router.get('/campuses', getCampuses);
router.get('/campuses/:code', getCampusByCode);
router.get('/campuses/:campusCode/buildings', getBuildingsByCampus);
router.get('/buildings/:buildingId/floors', getFloorsByBuilding);
router.get('/floors/:floorId/rooms', getRoomsByFloor);

router.get('/carriers', getCarriers);
router.get('/carrier/detect', detectCarrier);

// Name of the place at a position ("Dr. Hilla Limann Hall"); nothing is stored.
router.get('/place', getPlace);

// Coverage responses only contain ~50 m grid-cell centres, never raw positions.
router.get('/nearby', getNearbyCoverage);
router.get('/coverage/cells', getCoverageCells);
router.get('/analytics/carriers', getCarrierAnalytics);

// ==================== AUTHENTICATED ====================

router.use(authMiddleware);

router.post('/measurements', uploadLimiter, submitMeasurements);
router.get('/measurements', getMeasurements);

export default router;
