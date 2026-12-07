import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSignalQuality,
  generationForTechnology,
  isPlausibleDbm,
  qualityBand,
} from '../../src/services/hotspot/signalQuality.js';

test('LTE RSRP maps onto the usual bands', () => {
  assert.equal(computeSignalQuality('LTE', -80, null), 80);
  assert.equal(computeSignalQuality('LTE', -90, null), 60);
  assert.equal(computeSignalQuality('LTE', -100, null), 40);
  assert.equal(computeSignalQuality('LTE', -110, null), 20);
  assert.equal(qualityBand(computeSignalQuality('LTE', -80, null)!), 'excellent');
  assert.equal(qualityBand(computeSignalQuality('LTE', -95, null)!), 'fair');
});

test('quality is clamped to 0–100', () => {
  assert.equal(computeSignalQuality('LTE', -44, null), 100);
  assert.equal(computeSignalQuality('LTE', -140, null), 0);
});

test('each technology uses its own range', () => {
  assert.equal(computeSignalQuality('WCDMA', -75, null), 80);
  assert.equal(computeSignalQuality('GSM', -70, null), 80);
  assert.equal(computeSignalQuality('NR', -90, null), 60);
});

test('falls back to signal bars, and to null when nothing was measured', () => {
  assert.equal(computeSignalQuality(null, null, 3), 75);
  assert.equal(computeSignalQuality('LTE', null, 2), 50);
  assert.equal(computeSignalQuality(null, null, null), null);
  // A dBm value without a technology cannot be scored.
  assert.equal(computeSignalQuality(null, -85, null), null);
});

test('generation follows the radio technology', () => {
  assert.equal(generationForTechnology('NR'), '5G');
  assert.equal(generationForTechnology('LTE'), '4G');
  assert.equal(generationForTechnology('WCDMA'), '3G');
  assert.equal(generationForTechnology('GSM'), '2G');
});

test('plausible dBm ranges reject sensor garbage', () => {
  assert.equal(isPlausibleDbm('LTE', -44), true);
  assert.equal(isPlausibleDbm('LTE', -140), true);
  assert.equal(isPlausibleDbm('LTE', -30), false);
  assert.equal(isPlausibleDbm('GSM', -120), false);
  assert.equal(isPlausibleDbm('LTE', Number.NaN), false);
});
