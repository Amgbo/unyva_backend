import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMeasurement } from '../../src/services/hotspot/measurementValidation.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');

/** A valid Android reading near Balme Library on MTN 4G. */
function androidReading(overrides: Record<string, unknown> = {}) {
  return {
    idempotency_key: 'k-1',
    measured_at: '2026-12-01T11:59:30.000Z',
    latitude: 5.6505,
    longitude: -0.1869,
    accuracy_m: 12,
    location_age_ms: 2_000,
    is_mocked: false,
    connection_type: 'cellular',
    carrier_source: 'sim',
    mcc_mnc: '62001',
    radio_technology: 'LTE',
    signal_dbm: -92,
    signal_level: 3,
    ...overrides,
  };
}

const speedTest = {
  download_mbps: 12.4,
  upload_mbps: 4.1,
  latency_ms: 68,
  jitter_ms: 9,
  packet_loss_pct: 0,
  bytes_downloaded: 4_194_304,
  bytes_uploaded: 1_048_576,
  server: 'speed.cloudflare.com',
};

function rejectionReason(input: unknown): string | null {
  const outcome = validateMeasurement(input, NOW);
  return outcome.ok ? null : outcome.reason;
}

test('accepts a valid Android reading and computes quality on the server', () => {
  const outcome = validateMeasurement(androidReading({ signal_quality: 99 }), NOW);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.value.networkType, '4G');
  assert.equal(outcome.value.signalDbm, -92);
  // -92 dBm LTE = 56%; the client's signal_quality is ignored.
  assert.equal(outcome.value.signalQuality, 56);
  assert.equal(outcome.value.mccMnc, '62001');
});

test('rejects readings without a confirmed carrier', () => {
  assert.equal(rejectionReason(androidReading({ mcc_mnc: undefined })), 'missing_carrier_code');
  assert.equal(rejectionReason(androidReading({ mcc_mnc: 'MTN' })), 'missing_carrier_code');
  assert.equal(rejectionReason(androidReading({ carrier_source: undefined })), 'invalid_carrier_source');
  assert.equal(
    rejectionReason(androidReading({ carrier_source: 'user_selected', carrier_id: undefined })),
    'missing_carrier_id'
  );
  assert.equal(
    rejectionReason(androidReading({ carrier_source: 'user_selected', carrier_id: 0 })),
    'missing_carrier_id'
  );
});

test('rejects bad or stale locations', () => {
  assert.equal(rejectionReason(androidReading({ latitude: 0, longitude: 0 })), 'outside_service_area');
  assert.equal(rejectionReason(androidReading({ latitude: 91 })), 'invalid_coordinates');
  assert.equal(rejectionReason(androidReading({ accuracy_m: undefined })), 'missing_accuracy');
  assert.equal(rejectionReason(androidReading({ accuracy_m: 0 })), 'missing_accuracy');
  assert.equal(rejectionReason(androidReading({ accuracy_m: 80 })), 'poor_accuracy');
  assert.equal(rejectionReason(androidReading({ location_age_ms: 120_000 })), 'stale_location');
  assert.equal(rejectionReason(androidReading({ is_mocked: true })), 'mocked_location');
});

test('rejects timestamps in the future or too old', () => {
  assert.equal(rejectionReason(androidReading({ measured_at: '2026-12-01T12:10:00.000Z' })), 'timestamp_in_future');
  assert.equal(rejectionReason(androidReading({ measured_at: '2026-11-20T12:00:00.000Z' })), 'timestamp_too_old');
  assert.equal(rejectionReason(androidReading({ measured_at: 'yesterday' })), 'invalid_timestamp');
});

test('rejects implausible signal values', () => {
  assert.equal(rejectionReason(androidReading({ signal_dbm: -20 })), 'signal_out_of_range');
  assert.equal(rejectionReason(androidReading({ radio_technology: 'WIFI' })), 'invalid_radio_technology');
  assert.equal(
    rejectionReason(androidReading({ radio_technology: undefined, signal_level: undefined })),
    'signal_out_of_range'
  );
  assert.equal(rejectionReason(androidReading({ signal_level: 7 })), 'invalid_signal_level');
});

test('an iPhone reading needs a speed test because it has no signal value', () => {
  const iphone = {
    idempotency_key: 'ios-1',
    measured_at: '2026-12-01T11:59:50.000Z',
    latitude: 5.6505,
    longitude: -0.1869,
    accuracy_m: 8,
    connection_type: 'cellular',
    carrier_source: 'ip_asn',
    carrier_id: 2,
    network_generation: '4G',
  };
  assert.equal(rejectionReason(iphone), 'no_measurement_data');

  const outcome = validateMeasurement({ ...iphone, speed_test: speedTest }, NOW);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.value.signalQuality, null);
  assert.equal(outcome.value.networkType, '4G');
  assert.equal(outcome.value.speedTest?.downloadMbps, 12.4);
});

test('speed tests only count over mobile data and with enough data moved', () => {
  const overWifi = validateMeasurement(androidReading({ connection_type: 'wifi', speed_test: speedTest }), NOW);
  assert.equal(overWifi.ok, true);
  if (overWifi.ok) {
    assert.equal(overWifi.value.speedTest, null);
    assert.equal(overWifi.value.speedTestDiscarded, 'not_on_mobile_data');
    // The cell signal reading itself is still valid on Wi-Fi.
    assert.equal(overWifi.value.signalQuality, 56);
  }

  const tiny = validateMeasurement(androidReading({ speed_test: { ...speedTest, bytes_downloaded: 2_000 } }), NOW);
  assert.equal(tiny.ok, true);
  if (tiny.ok) assert.equal(tiny.value.speedTestDiscarded, 'too_little_data');

  const bogus = validateMeasurement(androidReading({ speed_test: { ...speedTest, latency_ms: -5 } }), NOW);
  assert.equal(bogus.ok, true);
  if (bogus.ok) assert.equal(bogus.value.speedTestDiscarded, 'invalid_values');
});

test('requires an idempotency key', () => {
  const outcome = validateMeasurement(androidReading({ idempotency_key: '' }), NOW);
  assert.equal(outcome.ok, false);
  if (!outcome.ok) {
    assert.equal(outcome.reason, 'missing_idempotency_key');
    assert.equal(outcome.idempotencyKey, null);
  }
  assert.equal(rejectionReason(null), 'invalid_payload');
});
