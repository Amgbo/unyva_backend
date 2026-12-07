import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSpot,
  compareSpots,
  computeConfidence,
  freshnessState,
  overallScore,
  performanceScore,
  pickRecommended,
  type CellAggregate,
} from '../../src/services/hotspot/scoring.js';
import { cellCenter, cellForPoint, haversineMeters } from '../../src/services/hotspot/grid.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const ORIGIN = { latitude: 5.6505, longitude: -0.1869 };

function aggregate(overrides: Partial<CellAggregate> = {}): CellAggregate {
  const cell = cellForPoint(ORIGIN.latitude, ORIGIN.longitude);
  return {
    carrier_id: 1,
    cell_x: cell.x,
    cell_y: cell.y,
    reports: 8,
    signal_reports: 8,
    speed_tests: 0,
    contributors: 3,
    avg_accuracy_m: 12,
    quality: 70,
    quality_stddev: 5,
    median_dbm: -85,
    download_mbps: null,
    upload_mbps: null,
    latency_ms: null,
    n_2g: 0,
    n_3g: 1,
    n_4g: 7,
    n_5g: 0,
    last_measurement_at: minutesAgo(5),
    ...overrides,
  };
}

test('freshness windows', () => {
  assert.equal(freshnessState(minutesAgo(5), NOW), 'fresh');
  assert.equal(freshnessState(minutesAgo(30), NOW), 'recent');
  assert.equal(freshnessState(minutesAgo(5 * 60), NOW), 'today');
  assert.equal(freshnessState(minutesAgo(3 * 24 * 60), NOW), 'older');
  assert.equal(freshnessState(minutesAgo(10 * 24 * 60), NOW), 'historical');
});

test('a single report is never treated as reliable', () => {
  const one = computeConfidence({ reports: 1, contributors: 1, ageHours: 0, avgAccuracyM: 5, qualityStddev: 0 });
  assert.equal(one.label, 'initial_report');
  assert.ok(one.score <= 25);

  const fewPeople = computeConfidence({ reports: 9, contributors: 1, ageHours: 0, avgAccuracyM: 5, qualityStddev: 0 });
  assert.equal(fewPeople.label, 'limited');
  assert.ok(fewPeople.score <= 60);

  const solid = computeConfidence({ reports: 12, contributors: 4, ageHours: 1, avgAccuracyM: 10, qualityStddev: 4 });
  assert.equal(solid.label, 'normal');
  assert.ok(solid.score > 80);
});

test('confidence drops with age and poor accuracy', () => {
  const fresh = computeConfidence({ reports: 12, contributors: 4, ageHours: 1, avgAccuracyM: 10, qualityStddev: 4 });
  const old = computeConfidence({ reports: 12, contributors: 4, ageHours: 144, avgAccuracyM: 10, qualityStddev: 4 });
  const blurry = computeConfidence({ reports: 12, contributors: 4, ageHours: 1, avgAccuracyM: 50, qualityStddev: 4 });
  assert.ok(old.score < fresh.score);
  assert.ok(blurry.score < fresh.score);
});

test('performance and overall scores', () => {
  assert.equal(performanceScore(null, null), null);
  assert.equal(performanceScore(25, 50), 100);
  assert.ok(performanceScore(5, 100)! > performanceScore(1, 400)!);
  assert.equal(overallScore(80, null), 80);
  assert.equal(overallScore(null, 60), 60);
  assert.equal(overallScore(80, 60), 70);
  assert.equal(overallScore(null, null), null);
});

test('spots report the cell centre and distance, never a raw position', () => {
  const spot = buildSpot(aggregate(), NOW, ORIGIN);
  const center = cellCenter(spot.cell_x, spot.cell_y);
  assert.equal(spot.latitude, center.latitude);
  assert.equal(spot.longitude, center.longitude);
  assert.ok(spot.distance_m! <= 40);
  assert.equal(spot.dominant_network_type, '4G');
  assert.equal(spot.freshness_state, 'fresh');
  assert.equal(spot.signal_label, 'good');
});

test('a fresh nearby spot outranks an old distant spot with many reports', () => {
  const near = buildSpot(aggregate({ reports: 3, contributors: 2, quality: 55 }), NOW, ORIGIN);
  const farOld = buildSpot(
    aggregate({
      cell_x: near.cell_x + 20,
      reports: 200,
      contributors: 40,
      quality: 95,
      last_measurement_at: minutesAgo(4 * 24 * 60),
    }),
    NOW,
    ORIGIN
  );
  assert.deepEqual([farOld, near].sort(compareSpots).map((s) => s.id), [near.id, farOld.id]);
});

test('within the same distance band the better signal wins', () => {
  const weak = buildSpot(aggregate({ quality: 40 }), NOW, ORIGIN);
  const strong = buildSpot(aggregate({ cell_y: weak.cell_y + 1, quality: 85 }), NOW, ORIGIN);
  assert.ok(Math.floor(weak.distance_m! / 100) === Math.floor(strong.distance_m! / 100));
  assert.equal([weak, strong].sort(compareSpots)[0].id, strong.id);
});

test('recommendation needs a good score, recent data and more than one report', () => {
  const single = buildSpot(aggregate({ reports: 1, contributors: 1, quality: 95 }), NOW, ORIGIN);
  const stale = buildSpot(
    aggregate({ cell_x: single.cell_x + 1, quality: 95, last_measurement_at: minutesAgo(3 * 24 * 60) }),
    NOW,
    ORIGIN
  );
  const weak = buildSpot(aggregate({ cell_x: single.cell_x + 2, quality: 40 }), NOW, ORIGIN);
  assert.equal(pickRecommended([single, stale, weak]), null);

  const good = buildSpot(aggregate({ cell_x: single.cell_x + 3, quality: 82 }), NOW, ORIGIN);
  assert.equal(pickRecommended([single, stale, weak, good])?.id, good.id);
});

test('grid cells are about 50 m and stable', () => {
  const a = cellForPoint(5.6505, -0.1869);
  const b = cellForPoint(5.6505, -0.1869);
  assert.deepEqual(a, b);
  const c = cellCenter(a.x, a.y);
  const neighbour = cellCenter(a.x + 1, a.y);
  const width = haversineMeters(c.latitude, c.longitude, neighbour.latitude, neighbour.longitude);
  assert.ok(width > 45 && width < 55, `cell width ${width}`);
});
