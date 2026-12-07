/**
 * Turns per-cell aggregates into coverage "spots": freshness, confidence,
 * signal / performance / overall scores, and ranking.
 */

import { hotspotConfig } from '../../config/hotspotConfig.js';
import { cellCenter, haversineMeters } from './grid.js';
import { qualityBand, type NetworkGeneration, type QualityBand } from './signalQuality.js';

export type FreshnessState = 'fresh' | 'recent' | 'today' | 'older' | 'historical';
export type ConfidenceLabel = 'initial_report' | 'limited' | 'normal';

/** One row of the per-cell aggregation query (see coverageService.ts). */
export interface CellAggregate {
  carrier_id: number;
  cell_x: number;
  cell_y: number;
  reports: number;
  signal_reports: number;
  speed_tests: number;
  contributors: number;
  avg_accuracy_m: number | null;
  quality: number | null;
  quality_stddev: number | null;
  median_dbm: number | null;
  download_mbps: number | null;
  upload_mbps: number | null;
  latency_ms: number | null;
  n_2g: number;
  n_3g: number;
  n_4g: number;
  n_5g: number;
  last_measurement_at: Date;
}

export interface CoverageSpot {
  id: string;
  carrier_id: number;
  cell_x: number;
  cell_y: number;
  /** Centre of the ~50 m grid cell, never an individual's exact position. */
  latitude: number;
  longitude: number;
  cell_size_m: number;
  distance_m: number | null;
  signal_quality: number | null;
  signal_label: QualityBand | null;
  median_signal_dbm: number | null;
  download_mbps: number | null;
  upload_mbps: number | null;
  latency_ms: number | null;
  performance_score: number | null;
  overall_score: number | null;
  report_count: number;
  signal_report_count: number;
  speed_test_count: number;
  contributor_count: number;
  confidence_score: number;
  confidence_label: ConfidenceLabel;
  dominant_network_type: NetworkGeneration | null;
  network_mix: Record<NetworkGeneration, number>;
  avg_accuracy_m: number | null;
  last_measurement_at: string;
  data_age_seconds: number;
  freshness_state: FreshnessState;
  is_historical: boolean;
}

const ACCEPTABLE_FRESHNESS: readonly FreshnessState[] = ['fresh', 'recent', 'today'];

export function freshnessState(lastMeasurementAt: Date, now: Date = new Date()): FreshnessState {
  const ageMs = Math.max(0, now.getTime() - lastMeasurementAt.getTime());
  const { freshMinutes, recentMinutes, todayHours, olderDays } = hotspotConfig.freshness;
  if (ageMs <= freshMinutes * 60_000) return 'fresh';
  if (ageMs <= recentMinutes * 60_000) return 'recent';
  if (ageMs <= todayHours * 3_600_000) return 'today';
  if (ageMs <= olderDays * 86_400_000) return 'older';
  return 'historical';
}

export function isAcceptableFreshness(state: FreshnessState): boolean {
  return ACCEPTABLE_FRESHNESS.includes(state);
}

/** 0–100 from measured download speed and latency; null without a speed test. */
export function performanceScore(downloadMbps: number | null, latencyMs: number | null): number | null {
  const p = hotspotConfig.performance;
  const downloadScore =
    downloadMbps != null && Number.isFinite(downloadMbps)
      ? Math.min(100, (Math.log2(1 + Math.max(0, downloadMbps)) / Math.log2(1 + p.fullScoreDownloadMbps)) * 100)
      : null;
  const latencyScore =
    latencyMs != null && Number.isFinite(latencyMs)
      ? clamp((p.worstLatencyMs - latencyMs) / (p.worstLatencyMs - p.bestLatencyMs), 0, 1) * 100
      : null;

  if (downloadScore != null && latencyScore != null) {
    return Math.round(downloadScore * p.downloadWeight + latencyScore * p.latencyWeight);
  }
  if (downloadScore != null) return Math.round(downloadScore);
  if (latencyScore != null) return Math.round(latencyScore);
  return null;
}

/** Average of the signal and performance scores, or whichever one exists. */
export function overallScore(signalQuality: number | null, performance: number | null): number | null {
  if (signalQuality != null && performance != null) return Math.round((signalQuality + performance) / 2);
  if (signalQuality != null) return Math.round(signalQuality);
  if (performance != null) return Math.round(performance);
  return null;
}

export function computeConfidence(input: {
  reports: number;
  contributors: number;
  ageHours: number;
  avgAccuracyM: number | null;
  qualityStddev: number | null;
}): { score: number; label: ConfidenceLabel } {
  const { reports, contributors, ageHours, avgAccuracyM, qualityStddev } = input;
  const c = hotspotConfig.confidence;

  const label: ConfidenceLabel =
    reports <= 1 ? 'initial_report' : reports <= 4 || contributors < 2 ? 'limited' : 'normal';

  const sample = Math.min(1, Math.log(1 + reports) / Math.log(1 + c.targetReports));
  const people = contributors >= 3 ? 1 : contributors === 2 ? 0.85 : 0.6;
  const age = Math.exp((-Math.LN2 * Math.max(0, ageHours)) / c.halfLifeHours);
  const accuracy = avgAccuracyM == null ? 0.8 : clamp(1 - (avgAccuracyM - 10) / 100, 0.6, 1);
  const consistency = qualityStddev == null ? 1 : clamp(1 - qualityStddev / 50, 0.5, 1);

  let score = Math.round(100 * sample * people * age * accuracy * consistency);
  if (label === 'initial_report') score = Math.min(score, 25);
  if (label === 'limited') score = Math.min(score, 60);

  return { score, label };
}

export function buildSpot(
  agg: CellAggregate,
  now: Date = new Date(),
  origin?: { latitude: number; longitude: number }
): CoverageSpot {
  const center = cellCenter(agg.cell_x, agg.cell_y);
  const lastAt = agg.last_measurement_at instanceof Date ? agg.last_measurement_at : new Date(agg.last_measurement_at);
  const ageMs = Math.max(0, now.getTime() - lastAt.getTime());
  const freshness = freshnessState(lastAt, now);

  const signal = toRoundedOrNull(agg.quality);
  const performance = performanceScore(numOrNull(agg.download_mbps), numOrNull(agg.latency_ms));
  const confidence = computeConfidence({
    reports: agg.reports,
    contributors: agg.contributors,
    ageHours: ageMs / 3_600_000,
    avgAccuracyM: numOrNull(agg.avg_accuracy_m),
    qualityStddev: numOrNull(agg.quality_stddev),
  });

  const networkMix: Record<NetworkGeneration, number> = {
    '2G': Number(agg.n_2g) || 0,
    '3G': Number(agg.n_3g) || 0,
    '4G': Number(agg.n_4g) || 0,
    '5G': Number(agg.n_5g) || 0,
  };

  return {
    id: `${agg.carrier_id}:${agg.cell_x}:${agg.cell_y}`,
    carrier_id: agg.carrier_id,
    cell_x: agg.cell_x,
    cell_y: agg.cell_y,
    latitude: center.latitude,
    longitude: center.longitude,
    cell_size_m: hotspotConfig.grid.approxCellMeters,
    distance_m: origin
      ? Math.round(haversineMeters(origin.latitude, origin.longitude, center.latitude, center.longitude))
      : null,
    signal_quality: signal,
    signal_label: signal != null ? qualityBand(signal) : null,
    median_signal_dbm: toRoundedOrNull(agg.median_dbm),
    download_mbps: toFixedOrNull(agg.download_mbps, 1),
    upload_mbps: toFixedOrNull(agg.upload_mbps, 1),
    latency_ms: toRoundedOrNull(agg.latency_ms),
    performance_score: performance,
    overall_score: overallScore(signal, performance),
    report_count: agg.reports,
    signal_report_count: agg.signal_reports,
    speed_test_count: agg.speed_tests,
    contributor_count: agg.contributors,
    confidence_score: confidence.score,
    confidence_label: confidence.label,
    dominant_network_type: dominantGeneration(networkMix),
    network_mix: networkMix,
    avg_accuracy_m: toRoundedOrNull(agg.avg_accuracy_m),
    last_measurement_at: lastAt.toISOString(),
    data_age_seconds: Math.floor(ageMs / 1000),
    freshness_state: freshness,
    is_historical: freshness === 'historical',
  };
}

/**
 * Ranking for "nearby now":
 *   1. acceptable freshness (within 24 h) before older data
 *   2. distance, in 100 m bands so quality can decide between close spots
 *   3. overall score  4. confidence  5. report count  6. exact distance
 * Results are already filtered to one carrier.
 */
export function compareSpots(a: CoverageSpot, b: CoverageSpot): number {
  const freshA = isAcceptableFreshness(a.freshness_state);
  const freshB = isAcceptableFreshness(b.freshness_state);
  if (freshA !== freshB) return freshA ? -1 : 1;

  const bandA = Math.floor((a.distance_m ?? 0) / 100);
  const bandB = Math.floor((b.distance_m ?? 0) / 100);
  if (bandA !== bandB) return bandA - bandB;

  const scoreA = a.overall_score ?? -1;
  const scoreB = b.overall_score ?? -1;
  if (scoreA !== scoreB) return scoreB - scoreA;

  if (a.confidence_score !== b.confidence_score) return b.confidence_score - a.confidence_score;
  if (a.report_count !== b.report_count) return b.report_count - a.report_count;
  return (a.distance_m ?? 0) - (b.distance_m ?? 0);
}

/**
 * The best place to go for better coverage: recent, scored well, and backed by
 * more than a single report. Ties go to the closer spot.
 */
export function pickRecommended(spots: CoverageSpot[]): CoverageSpot | null {
  const candidates = spots.filter(
    (s) =>
      isAcceptableFreshness(s.freshness_state) &&
      s.overall_score != null &&
      s.overall_score >= hotspotConfig.nearby.recommendMinScore &&
      s.confidence_label !== 'initial_report'
  );
  candidates.sort(
    (a, b) => (b.overall_score ?? 0) - (a.overall_score ?? 0) || (a.distance_m ?? 0) - (b.distance_m ?? 0)
  );
  return candidates[0] ?? null;
}

function dominantGeneration(mix: Record<NetworkGeneration, number>): NetworkGeneration | null {
  let best: NetworkGeneration | null = null;
  let bestCount = 0;
  // Iterate newest first so ties go to the newer generation.
  for (const gen of ['5G', '4G', '3G', '2G'] as NetworkGeneration[]) {
    if (mix[gen] > bestCount) {
      best = gen;
      bestCount = mix[gen];
    }
  }
  return best;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function numOrNull(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toRoundedOrNull(value: unknown): number | null {
  const n = numOrNull(value);
  return n == null ? null : Math.round(n);
}

function toFixedOrNull(value: unknown, digits: number): number | null {
  const n = numOrNull(value);
  if (n == null) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
