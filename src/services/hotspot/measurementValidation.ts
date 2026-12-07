/**
 * Validation for one uploaded measurement (schema_version 2). Pure: no database
 * access, so it is unit-tested directly. Carrier lookup happens afterwards in
 * the controller.
 */

import { hotspotConfig } from '../../config/hotspotConfig.js';
import {
  computeSignalQuality,
  generationForTechnology,
  isNetworkGeneration,
  isPlausibleDbm,
  isRadioTechnology,
  type NetworkGeneration,
  type RadioTechnology,
} from './signalQuality.js';

export type ConnectionType = 'cellular' | 'wifi' | 'other';
export type CarrierSource = 'sim' | 'ip_asn' | 'user_selected';

export type RejectReason =
  | 'invalid_payload'
  | 'missing_idempotency_key'
  | 'invalid_timestamp'
  | 'timestamp_in_future'
  | 'timestamp_too_old'
  | 'invalid_coordinates'
  | 'outside_service_area'
  | 'missing_accuracy'
  | 'poor_accuracy'
  | 'stale_location'
  | 'mocked_location'
  | 'invalid_connection_type'
  | 'invalid_carrier_source'
  | 'missing_carrier_code'
  | 'missing_carrier_id'
  | 'unknown_carrier_code'
  | 'invalid_carrier_id'
  | 'invalid_radio_technology'
  | 'signal_out_of_range'
  | 'invalid_signal_level'
  | 'no_measurement_data'
  | 'rate_limited'
  | 'server_error';

/** Reasons worth retrying later; everything else is dropped by the client. */
export const RETRYABLE_REASONS: ReadonlySet<RejectReason> = new Set<RejectReason>(['rate_limited', 'server_error']);

export type SpeedTestDiscardReason = 'not_on_mobile_data' | 'invalid_values' | 'too_little_data' | 'quota_exceeded';

export interface ValidatedSpeedTest {
  downloadMbps: number;
  uploadMbps: number;
  latencyMs: number;
  jitterMs: number | null;
  packetLossPct: number;
  bytesDownloaded: number;
  bytesUploaded: number | null;
  server: string | null;
}

export interface ValidatedMeasurement {
  idempotencyKey: string;
  measuredAt: Date;
  latitude: number;
  longitude: number;
  accuracyM: number;
  connectionType: ConnectionType;
  carrierSource: CarrierSource;
  mccMnc: string | null;
  claimedCarrierId: number | null;
  radioTechnology: RadioTechnology | null;
  networkType: NetworkGeneration | null;
  signalDbm: number | null;
  signalLevel: number | null;
  signalQuality: number | null;
  speedTest: ValidatedSpeedTest | null;
  speedTestDiscarded: SpeedTestDiscardReason | null;
}

export type ValidationOutcome =
  | { ok: true; value: ValidatedMeasurement }
  | { ok: false; reason: RejectReason; idempotencyKey: string | null };

export function validateMeasurement(input: unknown, now: Date = new Date()): ValidationOutcome {
  if (!input || typeof input !== 'object') return reject('invalid_payload', null);
  const m = input as Record<string, unknown>;
  const v = hotspotConfig.validation;

  const idempotencyKey = typeof m.idempotency_key === 'string' ? m.idempotency_key.trim() : '';
  if (!idempotencyKey || idempotencyKey.length > 100) return reject('missing_idempotency_key', null);
  const fail = (reason: RejectReason) => reject(reason, idempotencyKey);

  // Time
  const measuredAt = typeof m.measured_at === 'string' ? new Date(m.measured_at) : null;
  if (!measuredAt || Number.isNaN(measuredAt.getTime())) return fail('invalid_timestamp');
  if (measuredAt.getTime() - now.getTime() > v.maxFutureSkewMs) return fail('timestamp_in_future');
  if (now.getTime() - measuredAt.getTime() > v.maxPastAgeMs) return fail('timestamp_too_old');

  // Location
  const latitude = toNumber(m.latitude);
  const longitude = toNumber(m.longitude);
  if (latitude == null || longitude == null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return fail('invalid_coordinates');
  }
  const area = v.serviceArea;
  if (latitude < area.minLat || latitude > area.maxLat || longitude < area.minLng || longitude > area.maxLng) {
    return fail('outside_service_area');
  }
  const accuracyM = toNumber(m.accuracy_m);
  if (accuracyM == null || accuracyM <= 0) return fail('missing_accuracy');
  if (accuracyM > v.maxAccuracyM) return fail('poor_accuracy');
  const locationAgeMs = toNumber(m.location_age_ms);
  if (locationAgeMs != null && locationAgeMs > v.maxLocationAgeMs) return fail('stale_location');
  if (m.is_mocked === true) return fail('mocked_location');

  // Connection
  const connectionType = m.connection_type;
  if (connectionType !== 'cellular' && connectionType !== 'wifi' && connectionType !== 'other') {
    return fail('invalid_connection_type');
  }

  // Carrier
  const carrierSource = m.carrier_source;
  let mccMnc: string | null = null;
  let claimedCarrierId: number | null = null;
  if (carrierSource === 'sim') {
    mccMnc = typeof m.mcc_mnc === 'string' && /^\d{5,6}$/.test(m.mcc_mnc) ? m.mcc_mnc : null;
    if (!mccMnc) return fail('missing_carrier_code');
  } else if (carrierSource === 'ip_asn' || carrierSource === 'user_selected') {
    const id = toNumber(m.carrier_id);
    if (id == null || !Number.isInteger(id) || id <= 0) return fail('missing_carrier_id');
    claimedCarrierId = id;
  } else {
    return fail('invalid_carrier_source');
  }

  // Radio
  let radioTechnology: RadioTechnology | null = null;
  if (m.radio_technology != null) {
    if (!isRadioTechnology(m.radio_technology)) return fail('invalid_radio_technology');
    radioTechnology = m.radio_technology;
  }

  let signalDbm: number | null = null;
  if (m.signal_dbm != null) {
    const dbm = toNumber(m.signal_dbm);
    if (dbm == null || !radioTechnology || !isPlausibleDbm(radioTechnology, dbm)) return fail('signal_out_of_range');
    signalDbm = Math.round(dbm);
  }

  let signalLevel: number | null = null;
  if (m.signal_level != null) {
    const level = toNumber(m.signal_level);
    if (level == null || !Number.isInteger(level) || level < 0 || level > 4) return fail('invalid_signal_level');
    signalLevel = level;
  }

  const networkType: NetworkGeneration | null = radioTechnology
    ? generationForTechnology(radioTechnology)
    : isNetworkGeneration(m.network_generation)
      ? m.network_generation
      : null;

  const signalQuality = computeSignalQuality(radioTechnology, signalDbm, signalLevel);

  // Speed test (only meaningful over mobile data)
  let speedTest: ValidatedSpeedTest | null = null;
  let speedTestDiscarded: SpeedTestDiscardReason | null = null;
  if (m.speed_test != null) {
    if (connectionType !== 'cellular') {
      speedTestDiscarded = 'not_on_mobile_data';
    } else {
      const parsed = parseSpeedTest(m.speed_test);
      if (parsed === 'invalid') speedTestDiscarded = 'invalid_values';
      else if (parsed === 'too_little_data') speedTestDiscarded = 'too_little_data';
      else speedTest = parsed;
    }
  }

  if (signalQuality == null && speedTest == null) return fail('no_measurement_data');

  return {
    ok: true,
    value: {
      idempotencyKey,
      measuredAt,
      latitude,
      longitude,
      accuracyM,
      connectionType,
      carrierSource,
      mccMnc,
      claimedCarrierId,
      radioTechnology,
      networkType,
      signalDbm,
      signalLevel,
      signalQuality,
      speedTest,
      speedTestDiscarded,
    },
  };
}

function parseSpeedTest(raw: unknown): ValidatedSpeedTest | 'invalid' | 'too_little_data' {
  if (!raw || typeof raw !== 'object') return 'invalid';
  const s = raw as Record<string, unknown>;

  const downloadMbps = toNumber(s.download_mbps);
  const uploadMbps = toNumber(s.upload_mbps);
  const latencyMs = toNumber(s.latency_ms);
  const jitterMs = s.jitter_ms == null ? null : toNumber(s.jitter_ms);
  const packetLossPct = s.packet_loss_pct == null ? 0 : toNumber(s.packet_loss_pct);
  const bytesDownloaded = toNumber(s.bytes_downloaded);
  const bytesUploaded = s.bytes_uploaded == null ? null : toNumber(s.bytes_uploaded);

  if (
    downloadMbps == null || downloadMbps < 0 || downloadMbps > 2000 ||
    uploadMbps == null || uploadMbps < 0 || uploadMbps > 1000 ||
    latencyMs == null || latencyMs <= 0 || latencyMs > 10_000 ||
    (jitterMs != null && (jitterMs < 0 || jitterMs > 5_000)) ||
    packetLossPct == null || packetLossPct < 0 || packetLossPct > 100 ||
    bytesDownloaded == null || bytesDownloaded < 0 ||
    (bytesUploaded != null && bytesUploaded < 0)
  ) {
    return 'invalid';
  }
  if (bytesDownloaded < hotspotConfig.validation.minSpeedTestBytes) return 'too_little_data';

  return {
    downloadMbps,
    uploadMbps,
    latencyMs: Math.round(latencyMs),
    jitterMs: jitterMs == null ? null : Math.round(jitterMs),
    packetLossPct,
    bytesDownloaded: Math.round(bytesDownloaded),
    bytesUploaded: bytesUploaded == null ? null : Math.round(bytesUploaded),
    server: typeof s.server === 'string' ? s.server.slice(0, 100) : null,
  };
}

function reject(reason: RejectReason, idempotencyKey: string | null): ValidationOutcome {
  return { ok: false, reason, idempotencyKey };
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
