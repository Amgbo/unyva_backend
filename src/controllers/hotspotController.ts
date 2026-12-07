import { Request, Response } from 'express';
import {
  CampusModel,
  BuildingModel,
  FloorModel,
  RoomModel,
  DeviceProfileModel,
  MeasurementModel,
  ConfigurationModel,
} from '../models/hotspotModels.js';
import { hotspotConfig } from '../config/hotspotConfig.js';
import {
  validateMeasurement,
  RETRYABLE_REASONS,
  type RejectReason,
  type SpeedTestDiscardReason,
} from '../services/hotspot/measurementValidation.js';
import {
  findActiveCarrierById,
  findCarrierByAsn,
  findCarrierByMccMnc,
  getActiveCarriers,
  recordAsnObservation,
  type CarrierRecord,
} from '../services/hotspot/carrierResolver.js';
import { lookupAsn } from '../services/hotspot/asnLookup.js';
import { getCarrierAreaSummaries, getMapCells, getNearbySpots } from '../services/hotspot/coverageService.js';
import { compareSpots, overallScore, performanceScore, pickRecommended } from '../services/hotspot/scoring.js';
import { lookupPlace, placeAttributions } from '../services/hotspot/placeCatalog.js';

const normalizeIdentifier = (value: string): string => {
  const raw = String(value || '').trim();
  if (!raw) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

const sendError = (res: Response, status: number, error: string, extra: Record<string, unknown> = {}) => {
  res.status(status).json({ success: false, error, ...extra });
};

const toNumber = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const publicCarrier = (c: CarrierRecord) => ({
  id: c.id,
  name: c.name,
  country_code: c.country_code,
  network_code: c.network_code,
  mcc_mnc: c.mcc_mnc,
  display_color: c.display_color,
  is_active: c.is_active,
});

async function carrierNameMap(): Promise<Map<number, { name: string; color: string }>> {
  const carriers = await getActiveCarriers();
  return new Map(carriers.map((c) => [c.id, { name: c.name, color: c.display_color }]));
}

/**
 * Reads carrier_id / all_carriers from a query. Carrier-specific data is the
 * default: every carrier is returned only when all_carriers=true is explicit.
 */
async function parseCarrierScope(
  query: Request['query'],
  res: Response
): Promise<{ carrier: CarrierRecord | null } | null> {
  if (query.carrier_id !== undefined) {
    const id = toNumber(query.carrier_id);
    if (id == null || !Number.isInteger(id) || id <= 0) {
      sendError(res, 400, 'carrier_id must be a positive integer');
      return null;
    }
    const carrier = await findActiveCarrierById(id);
    if (!carrier) {
      sendError(res, 400, `Carrier ${id} does not exist or is inactive`, { code: 'INVALID_CARRIER' });
      return null;
    }
    return { carrier };
  }
  if (query.all_carriers === 'true') return { carrier: null };

  sendError(res, 400, 'carrier_id is required (pass all_carriers=true to include every carrier)', {
    code: 'CARRIER_REQUIRED',
  });
  return null;
}

// ==================== CONFIGURATION ====================

// GET /api/hotspot/config
export const getPublicConfig = async (_req: Request, res: Response): Promise<void> => {
  try {
    const configs = await ConfigurationModel.getAll(true);
    const publicConfig: Record<string, any> = {};
    for (const config of configs) {
      publicConfig[config.config_key] = config.config_value.value;
    }
    res.status(200).json({ success: true, config: publicConfig });
  } catch (err: any) {
    console.error('❌ Get Public Config Error:', err);
    sendError(res, 500, 'Failed to fetch configuration');
  }
};

// ==================== CAMPUS STRUCTURE ====================

// GET /api/hotspot/campuses
export const getCampuses = async (_req: Request, res: Response): Promise<void> => {
  try {
    const campuses = await CampusModel.findAll(true);
    res.status(200).json({ success: true, campuses });
  } catch (err: any) {
    console.error('❌ Get Campuses Error:', err);
    sendError(res, 500, 'Failed to fetch campuses');
  }
};

// GET /api/hotspot/campuses/:code
export const getCampusByCode = async (req: Request, res: Response): Promise<void> => {
  try {
    const campus = await CampusModel.findByCodeOrId(normalizeIdentifier(String(req.params.code)));
    if (!campus) {
      sendError(res, 404, 'Campus not found');
      return;
    }
    res.status(200).json({ success: true, campus });
  } catch (err: any) {
    console.error('❌ Get Campus By Code Error:', err);
    sendError(res, 500, 'Failed to fetch campus');
  }
};

// GET /api/hotspot/campuses/:campusCode/buildings
export const getBuildingsByCampus = async (req: Request, res: Response): Promise<void> => {
  try {
    const campus = await CampusModel.findByCodeOrId(normalizeIdentifier(String(req.params.campusCode)));
    if (!campus || !campus.id) {
      sendError(res, 404, 'Campus not found');
      return;
    }
    const buildings = await BuildingModel.findByCampus(campus.id, true);
    res.status(200).json({ success: true, buildings });
  } catch (err: any) {
    console.error('❌ Get Buildings By Campus Error:', err);
    sendError(res, 500, 'Failed to fetch buildings');
  }
};

// GET /api/hotspot/buildings/:buildingId/floors
export const getFloorsByBuilding = async (req: Request, res: Response): Promise<void> => {
  try {
    const buildingId = toNumber(req.params.buildingId);
    if (buildingId == null) {
      sendError(res, 400, 'buildingId must be a number');
      return;
    }
    const floors = await FloorModel.findByBuilding(buildingId, true);
    res.status(200).json({ success: true, floors });
  } catch (err: any) {
    console.error('❌ Get Floors By Building Error:', err);
    sendError(res, 500, 'Failed to fetch floors');
  }
};

// GET /api/hotspot/floors/:floorId/rooms
export const getRoomsByFloor = async (req: Request, res: Response): Promise<void> => {
  try {
    const floorId = toNumber(req.params.floorId);
    if (floorId == null) {
      sendError(res, 400, 'floorId must be a number');
      return;
    }
    const rooms = await RoomModel.findByFloor(floorId, true);
    res.status(200).json({ success: true, rooms });
  } catch (err: any) {
    console.error('❌ Get Rooms By Floor Error:', err);
    sendError(res, 500, 'Failed to fetch rooms');
  }
};

// ==================== CARRIERS ====================

// GET /api/hotspot/carriers
export const getCarriers = async (_req: Request, res: Response): Promise<void> => {
  try {
    const carriers = await getActiveCarriers();
    res.status(200).json({ success: true, carriers: carriers.map(publicCarrier) });
  } catch (err: any) {
    console.error('❌ Get Carriers Error:', err);
    sendError(res, 500, 'Failed to fetch carriers');
  }
};

/**
 * GET /api/hotspot/carrier/detect
 * Detects the carrier from the caller's IP address. Only meaningful when the
 * phone is on mobile data; iPhones use it because iOS hides the SIM carrier.
 */
export const detectCarrier = async (req: Request, res: Response): Promise<void> => {
  try {
    const lookup = await lookupAsn(req.ip);
    if (lookup.asn == null) {
      res.status(200).json({ success: true, carrier: null, reason: lookup.reason });
      return;
    }

    const match = await findCarrierByAsn(lookup.asn);
    if (!match) {
      res.status(200).json({
        success: true,
        carrier: null,
        reason: 'unknown_network',
        asn: lookup.asn,
        network_name: lookup.organization,
      });
      return;
    }

    res.status(200).json({
      success: true,
      carrier: publicCarrier(match.carrier),
      source: 'ip_asn',
      mapping: match.source,
      asn: lookup.asn,
      network_name: lookup.organization,
    });
  } catch (err: any) {
    console.error('❌ Detect Carrier Error:', err);
    sendError(res, 500, 'Failed to detect carrier');
  }
};

// ==================== MEASUREMENTS ====================

interface AcceptedItem {
  idempotency_key: string;
  id: number;
  duplicate: boolean;
  carrier_id: number;
  signal_quality: number | null;
  /** 0–100 from the saved speed test (download and latency); null without one. */
  performance_score: number | null;
  /** Signal and performance combined, scored the same way as coverage spots. */
  overall_score: number | null;
  speed_test_saved: boolean;
  speed_test_discarded: SpeedTestDiscardReason | null;
}

interface RejectedItem {
  idempotency_key: string | null;
  reason: RejectReason;
  retryable: boolean;
}

/**
 * POST /api/hotspot/measurements
 *
 * Body (schema_version 2):
 *   { schema_version: 2, upload_connection_type, device_profile, measurements: [...] }
 * Each item is validated on its own. The response lists accepted and rejected
 * items so the app removes what was stored or can never be stored, and keeps
 * only retryable items.
 */
export const submitMeasurements = async (req: any, res: Response): Promise<void> => {
  try {
    const studentId: string | undefined = req.user?.student_id;
    if (!studentId) {
      sendError(res, 401, 'Authentication required');
      return;
    }

    const body = req.body ?? {};
    if (body.schema_version !== 2) {
      sendError(res, 426, 'This version of the app is out of date. Please update to submit network readings.', {
        code: 'OUTDATED_CLIENT',
      });
      return;
    }

    const items: unknown[] = Array.isArray(body.measurements) ? body.measurements : [];
    if (items.length === 0 || items.length > hotspotConfig.validation.maxBatchSize) {
      sendError(res, 400, `measurements must contain 1 to ${hotspotConfig.validation.maxBatchSize} items`);
      return;
    }

    const device = body.device_profile ?? {};
    const platform = typeof device.platform === 'string' ? device.platform.slice(0, 10) : null;
    const deviceProfile = await DeviceProfileModel.findOrCreate({
      platform: device.platform,
      manufacturer: device.manufacturer,
      model: device.model,
      os_version: device.os_version,
      app_version: device.app_version,
      capabilities: {},
    });

    const usage = await MeasurementModel.countRecentForUser(studentId);
    let measurementsUsed = usage.measurements;
    let speedTestsUsed = usage.speedTests;

    // ASN of this request, used to learn which network belongs to which
    // carrier from Android uploads sent over mobile data.
    const uploadedOverCellular = body.upload_connection_type === 'cellular';
    const requestAsn = uploadedOverCellular ? await lookupAsn(req.ip) : null;

    const now = new Date();
    const accepted: AcceptedItem[] = [];
    const rejected: RejectedItem[] = [];
    const rejectItem = (key: string | null, reason: RejectReason) =>
      rejected.push({ idempotency_key: key, reason, retryable: RETRYABLE_REASONS.has(reason) });

    for (const item of items) {
      const outcome = validateMeasurement(item, now);
      if (!outcome.ok) {
        rejectItem(outcome.idempotencyKey, outcome.reason);
        continue;
      }
      const m = outcome.value;

      const carrier =
        m.carrierSource === 'sim'
          ? await findCarrierByMccMnc(m.mccMnc!)
          : await findActiveCarrierById(m.claimedCarrierId!);
      if (!carrier) {
        rejectItem(m.idempotencyKey, m.carrierSource === 'sim' ? 'unknown_carrier_code' : 'invalid_carrier_id');
        continue;
      }

      if (measurementsUsed >= hotspotConfig.quotas.measurementsPerHour) {
        rejectItem(m.idempotencyKey, 'rate_limited');
        continue;
      }

      let speedTest = m.speedTest;
      let speedTestDiscarded = m.speedTestDiscarded;
      if (speedTest && speedTestsUsed >= hotspotConfig.quotas.speedTestsPerHour) {
        speedTest = null;
        speedTestDiscarded = 'quota_exceeded';
        if (m.signalQuality == null) {
          rejectItem(m.idempotencyKey, 'rate_limited');
          continue;
        }
      }

      try {
        const saved = await MeasurementModel.insertWithSpeedTest(
          {
            userId: studentId,
            carrierId: carrier.id,
            deviceProfileId: Number(deviceProfile.id),
            latitude: m.latitude,
            longitude: m.longitude,
            accuracyM: m.accuracyM,
            measuredAt: m.measuredAt,
            signalDbm: m.signalDbm,
            signalQuality: m.signalQuality,
            signalLevel: m.signalLevel,
            radioTechnology: m.radioTechnology,
            networkType: m.networkType,
            connectionType: m.connectionType,
            carrierSource: m.carrierSource,
            mccMnc: m.mccMnc,
            platform,
            idempotencyKey: m.idempotencyKey,
          },
          speedTest ? { ...speedTest, testedAt: m.measuredAt } : null
        );

        if (!saved.duplicate) {
          measurementsUsed++;
          if (saved.speedTestSaved) speedTestsUsed++;
        }

        const performance =
          speedTest && saved.speedTestSaved ? performanceScore(speedTest.downloadMbps, speedTest.latencyMs) : null;

        accepted.push({
          idempotency_key: m.idempotencyKey,
          id: saved.id,
          duplicate: saved.duplicate,
          carrier_id: carrier.id,
          signal_quality: m.signalQuality,
          performance_score: performance,
          overall_score: overallScore(m.signalQuality, performance),
          speed_test_saved: saved.speedTestSaved,
          speed_test_discarded: speedTestDiscarded,
        });

        const recentEnough = now.getTime() - m.measuredAt.getTime() < 5 * 60_000;
        if (
          !saved.duplicate &&
          m.carrierSource === 'sim' &&
          m.connectionType === 'cellular' &&
          recentEnough &&
          requestAsn?.asn != null
        ) {
          recordAsnObservation(requestAsn.asn, carrier.id).catch((err) =>
            console.warn('[Hotspot] Could not record ASN observation:', err?.message ?? err)
          );
        }
      } catch (err: any) {
        console.error('[Hotspot] Failed to store measurement:', err?.message ?? err);
        rejectItem(m.idempotencyKey, 'server_error');
      }
    }

    if (rejected.length > 0) {
      const reasons = rejected.reduce<Record<string, number>>((acc, r) => {
        acc[r.reason] = (acc[r.reason] ?? 0) + 1;
        return acc;
      }, {});
      console.warn(`[Hotspot] ${rejected.length}/${items.length} measurements rejected`, reasons);
    }

    res.status(200).json({ success: true, accepted, rejected });
  } catch (err: any) {
    console.error('❌ Submit Measurements Error:', err);
    sendError(res, 500, 'Failed to submit measurements');
  }
};

// GET /api/hotspot/measurements (the signed-in user's own readings)
export const getMeasurements = async (req: any, res: Response): Promise<void> => {
  try {
    const studentId = req.user?.student_id;
    if (!studentId) {
      sendError(res, 401, 'Authentication required');
      return;
    }
    const measurements = await MeasurementModel.findByUser(studentId, {
      limit: toNumber(req.query.limit) ?? 50,
      offset: toNumber(req.query.offset) ?? 0,
      carrierId: toNumber(req.query.carrier_id) ?? undefined,
    });
    res.status(200).json({ success: true, measurements, count: measurements.length });
  } catch (err: any) {
    console.error('❌ Get Measurements Error:', err);
    sendError(res, 500, 'Failed to fetch measurements');
  }
};

// ==================== COVERAGE ====================

/**
 * GET /api/hotspot/nearby?latitude&longitude&carrier_id[&radius_m][&accuracy_m]
 * Live coverage around the phone for one carrier, ranked, with a recommended
 * spot when one is good enough. all_carriers=true drops the carrier filter.
 */
export const getNearbyCoverage = async (req: Request, res: Response): Promise<void> => {
  try {
    const latitude = toNumber(req.query.latitude);
    const longitude = toNumber(req.query.longitude);
    if (latitude == null || longitude == null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      sendError(res, 400, 'latitude (-90 to 90) and longitude (-180 to 180) are required');
      return;
    }

    const rawRadius = req.query.radius_m ?? req.query.radiusMeters;
    let radiusM: number = hotspotConfig.nearby.defaultRadiusM;
    if (rawRadius !== undefined) {
      const r = toNumber(rawRadius);
      if (r == null || r < 50 || r > hotspotConfig.nearby.maxRadiusM) {
        sendError(res, 400, `radius_m must be between 50 and ${hotspotConfig.nearby.maxRadiusM}`);
        return;
      }
      radiusM = r;
    }

    const accuracyM = req.query.accuracy_m !== undefined ? toNumber(req.query.accuracy_m) : null;
    if (req.query.accuracy_m !== undefined && (accuracyM == null || accuracyM <= 0)) {
      sendError(res, 400, 'accuracy_m must be a positive number');
      return;
    }

    const scope = await parseCarrierScope(req.query, res);
    if (!scope) return;

    const spots = await getNearbySpots({
      latitude,
      longitude,
      radiusM,
      carrierId: scope.carrier?.id ?? null,
      carrierNames: await carrierNameMap(),
    });

    spots.sort(compareSpots);
    const nearby = spots.slice(0, hotspotConfig.nearby.maxResults);
    const recommended = scope.carrier ? pickRecommended(spots) : null;

    res.status(200).json({
      success: true,
      generated_at: new Date().toISOString(),
      query: {
        latitude,
        longitude,
        accuracy_m: accuracyM,
        radius_m: radiusM,
        carrier_id: scope.carrier?.id ?? null,
        all_carriers: scope.carrier == null,
      },
      carrier: scope.carrier ? publicCarrier(scope.carrier) : null,
      nearby,
      recommended,
    });
  } catch (err: any) {
    console.error('❌ Get Nearby Coverage Error:', err);
    sendError(res, 500, 'Failed to fetch nearby coverage');
  }
};

/**
 * GET /api/hotspot/place?latitude&longitude
 * Names the place at a position:
 *   { place: { name, relation: 'inside'|'near', distance_m, category, source } | null,
 *     area: "University of Ghana" | null, attribution: [...] }
 * The position is only used for the lookup; it is not stored or logged.
 */
export const getPlace = async (req: Request, res: Response): Promise<void> => {
  try {
    const latitude = toNumber(req.query.latitude);
    const longitude = toNumber(req.query.longitude);
    if (latitude == null || longitude == null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      sendError(res, 400, 'latitude (-90 to 90) and longitude (-180 to 180) are required');
      return;
    }

    const { place, area } = await lookupPlace(latitude, longitude);
    res.status(200).json({ success: true, place, area, attribution: placeAttributions() });
  } catch (err: any) {
    console.error('❌ Get Place Error:', err?.message ?? err);
    sendError(res, 500, 'Failed to look up the place');
  }
};

/**
 * GET /api/hotspot/coverage/cells?min_lat&min_lng&max_lat&max_lng&carrier_id|all_carriers=true
 * Grid cells for the coverage map (up to 90 days, refreshed every few minutes).
 */
export const getCoverageCells = async (req: Request, res: Response): Promise<void> => {
  try {
    const minLat = toNumber(req.query.min_lat);
    const minLng = toNumber(req.query.min_lng);
    const maxLat = toNumber(req.query.max_lat);
    const maxLng = toNumber(req.query.max_lng);
    if (
      minLat == null || minLng == null || maxLat == null || maxLng == null ||
      minLat > maxLat || minLng > maxLng ||
      Math.abs(minLat) > 90 || Math.abs(maxLat) > 90 || Math.abs(minLng) > 180 || Math.abs(maxLng) > 180
    ) {
      sendError(res, 400, 'min_lat, min_lng, max_lat and max_lng must describe a valid area');
      return;
    }
    const maxSpan = hotspotConfig.map.maxBboxSpanDegrees;
    if (maxLat - minLat > maxSpan || maxLng - minLng > maxSpan) {
      sendError(res, 400, `The requested area is too large (max ${maxSpan}° per side). Zoom in.`, {
        code: 'AREA_TOO_LARGE',
      });
      return;
    }

    const scope = await parseCarrierScope(req.query, res);
    if (!scope) return;

    const { cells, refreshedAt } = await getMapCells({
      minLat,
      minLng,
      maxLat,
      maxLng,
      carrierId: scope.carrier?.id ?? null,
      carrierNames: await carrierNameMap(),
    });

    res.status(200).json({
      success: true,
      carrier_id: scope.carrier?.id ?? null,
      refreshed_at: refreshedAt,
      cells,
    });
  } catch (err: any) {
    console.error('❌ Get Coverage Cells Error:', err);
    sendError(res, 500, 'Failed to fetch coverage map');
  }
};

/**
 * GET /api/hotspot/analytics/carriers[?campus_code=LEGON]
 * Carrier comparison for the area around a campus over the last 30 days.
 */
export const getCarrierAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const code = typeof req.query.campus_code === 'string' ? normalizeIdentifier(req.query.campus_code) : '';
    const campus = code ? await CampusModel.findByCodeOrId(code) : (await CampusModel.findAll(true))[0] ?? null;
    if (!campus) {
      sendError(res, 404, 'Campus not found');
      return;
    }

    const carriers = await getActiveCarriers();
    const summaries = await getCarrierAreaSummaries({
      latitude: Number(campus.latitude),
      longitude: Number(campus.longitude),
      radiusM: hotspotConfig.map.analyticsRadiusM,
      carriers,
    });

    res.status(200).json({
      success: true,
      campus: { id: campus.id, code: campus.code, name: campus.name },
      window_days: hotspotConfig.map.analyticsWindowDays,
      radius_m: hotspotConfig.map.analyticsRadiusM,
      carriers: summaries,
    });
  } catch (err: any) {
    console.error('❌ Get Carrier Analytics Error:', err);
    sendError(res, 500, 'Failed to fetch carrier analytics');
  }
};
