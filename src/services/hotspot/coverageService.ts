/**
 * Coverage queries.
 *
 * "Nearby now" is computed live from raw measurements (PostGIS radius search,
 * grouped into the fixed grid), so it always reflects the latest readings.
 * The map and campus analytics read hotspot_coverage_cells, which the
 * background job rebuilds every few minutes with the same aggregation.
 */

import { pool } from '../../db.js';
import { hotspotConfig } from '../../config/hotspotConfig.js';
import { cellHalfDiagonalMeters, cellKey, metersToDegrees } from './grid.js';
import { buildSpot, type CellAggregate, type CoverageSpot, type ConfidenceLabel, freshnessState } from './scoring.js';
import { qualityBand, type NetworkGeneration } from './signalQuality.js';
import { labelCells, NO_LABEL, type SpotLabel } from './placeLabels.js';

export type LabelledSpot = CoverageSpot &
  SpotLabel & {
    carrier_name: string | null;
    carrier_color: string | null;
  };

// ---------------------------------------------------------------------------
// Aggregation over raw measurements
// ---------------------------------------------------------------------------

export async function queryCellAggregates(opts: {
  carrierId: number | null;
  maxAgeDays: number;
  center?: { latitude: number; longitude: number; radiusM: number };
}): Promise<CellAggregate[]> {
  const params: unknown[] = [
    hotspotConfig.grid.cellDegrees,
    hotspotConfig.nearby.halfLifeHours * 3600,
    Math.round(opts.maxAgeDays),
  ];
  const filters: string[] = [];

  if (opts.carrierId != null) {
    params.push(opts.carrierId);
    filters.push(`AND m.carrier_id = $${params.length}`);
  }

  if (opts.center) {
    // Points within radius + half a cell diagonal: every cell whose centre is
    // inside the radius then has all of its readings.
    params.push(opts.center.longitude, opts.center.latitude, opts.center.radiusM + cellHalfDiagonalMeters());
    const n = params.length;
    filters.push(
      `AND ST_DWithin(m.geog, ST_SetSRID(ST_MakePoint($${n - 2}::float8, $${n - 1}::float8), 4326)::geography, $${n}::float8)`
    );
  }

  const sql = `
    WITH pts AS (
      SELECT
        m.carrier_id,
        m.user_id,
        m.accuracy::float8 AS acc,
        m.signal_quality::float8 AS q,
        m.signal_strength AS dbm,
        m.network_type,
        m.measurement_timestamp AS ts,
        st.download_speed::float8 AS dl,
        st.upload_speed::float8 AS ul,
        st.latency::float8 AS lat_ms,
        floor(m.longitude::float8 / $1::float8)::int AS cell_x,
        floor(m.latitude::float8 / $1::float8)::int AS cell_y,
        exp(-ln(2) * GREATEST(0, extract(epoch FROM (now() - m.measurement_timestamp))::float8) / $2::float8)::float8 AS w
      FROM hotspot_measurements m
      LEFT JOIN hotspot_speed_tests st ON st.measurement_id = m.id
      WHERE m.data_version >= 1
        AND m.measurement_timestamp >= now() - make_interval(days => $3::int)
        ${filters.join('\n        ')}
    )
    SELECT
      carrier_id,
      cell_x,
      cell_y,
      count(*)::int AS reports,
      count(q)::int AS signal_reports,
      count(dl)::int AS speed_tests,
      count(DISTINCT user_id)::int AS contributors,
      avg(acc) AS avg_accuracy_m,
      sum(q * w) / NULLIF(sum(w) FILTER (WHERE q IS NOT NULL), 0) AS quality,
      stddev_pop(q) AS quality_stddev,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY dbm::float8) AS median_dbm,
      sum(dl * w) / NULLIF(sum(w) FILTER (WHERE dl IS NOT NULL), 0) AS download_mbps,
      sum(ul * w) / NULLIF(sum(w) FILTER (WHERE ul IS NOT NULL), 0) AS upload_mbps,
      sum(lat_ms * w) / NULLIF(sum(w) FILTER (WHERE lat_ms IS NOT NULL), 0) AS latency_ms,
      count(*) FILTER (WHERE network_type = '2G')::int AS n_2g,
      count(*) FILTER (WHERE network_type = '3G')::int AS n_3g,
      count(*) FILTER (WHERE network_type IN ('4G', 'LTE'))::int AS n_4g,
      count(*) FILTER (WHERE network_type = '5G')::int AS n_5g,
      max(ts) AS last_measurement_at
    FROM pts
    GROUP BY carrier_id, cell_x, cell_y
  `;

  const result = await pool.query(sql, params);
  return result.rows.map((r: any) => ({
    carrier_id: Number(r.carrier_id),
    cell_x: Number(r.cell_x),
    cell_y: Number(r.cell_y),
    reports: Number(r.reports),
    signal_reports: Number(r.signal_reports),
    speed_tests: Number(r.speed_tests),
    contributors: Number(r.contributors),
    avg_accuracy_m: numOrNull(r.avg_accuracy_m),
    quality: numOrNull(r.quality),
    quality_stddev: numOrNull(r.quality_stddev),
    median_dbm: numOrNull(r.median_dbm),
    download_mbps: numOrNull(r.download_mbps),
    upload_mbps: numOrNull(r.upload_mbps),
    latency_ms: numOrNull(r.latency_ms),
    n_2g: Number(r.n_2g),
    n_3g: Number(r.n_3g),
    n_4g: Number(r.n_4g),
    n_5g: Number(r.n_5g),
    last_measurement_at: new Date(r.last_measurement_at),
  }));
}

// ---------------------------------------------------------------------------
// Nearby now (live)
// ---------------------------------------------------------------------------

export async function getNearbySpots(opts: {
  latitude: number;
  longitude: number;
  radiusM: number;
  carrierId: number | null;
  carrierNames: Map<number, { name: string; color: string }>;
}): Promise<LabelledSpot[]> {
  const now = new Date();
  const aggregates = await queryCellAggregates({
    carrierId: opts.carrierId,
    maxAgeDays: hotspotConfig.nearby.maxAgeDays,
    center: { latitude: opts.latitude, longitude: opts.longitude, radiusM: opts.radiusM },
  });

  const spots = aggregates
    .map((agg) => buildSpot(agg, now, { latitude: opts.latitude, longitude: opts.longitude }))
    .filter((s) => (s.distance_m ?? Infinity) <= opts.radiusM);

  return attachLabels(spots, opts.carrierNames);
}

// ---------------------------------------------------------------------------
// Coverage grid table (map + analytics)
// ---------------------------------------------------------------------------

/** Rebuilds hotspot_coverage_cells from the last 90 days of readings. */
export async function rebuildCoverageCells(): Promise<number> {
  const now = new Date();
  const aggregates = await queryCellAggregates({ carrierId: null, maxAgeDays: hotspotConfig.map.maxAgeDays });
  const spots = aggregates.map((agg) => buildSpot(agg, now));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM hotspot_coverage_cells');
    if (spots.length > 0) {
      await client.query(
        `INSERT INTO hotspot_coverage_cells (
           carrier_id, cell_x, cell_y, center_latitude, center_longitude,
           report_count, signal_report_count, speed_test_count, contributor_count,
           signal_quality, median_signal_dbm, avg_download_mbps, avg_upload_mbps, avg_latency_ms,
           performance_score, overall_score, confidence_score, confidence_label,
           dominant_network_type, network_mix, avg_accuracy_m, last_measurement_at, refreshed_at
         )
         SELECT *, NOW() FROM unnest(
           $1::int[], $2::int[], $3::int[], $4::float8[], $5::float8[],
           $6::int[], $7::int[], $8::int[], $9::int[],
           $10::numeric[], $11::int[], $12::numeric[], $13::numeric[], $14::int[],
           $15::numeric[], $16::numeric[], $17::numeric[], $18::text[],
           $19::text[], $20::jsonb[], $21::numeric[], $22::timestamptz[]
         )`,
        [
          spots.map((s) => s.carrier_id),
          spots.map((s) => s.cell_x),
          spots.map((s) => s.cell_y),
          spots.map((s) => s.latitude),
          spots.map((s) => s.longitude),
          spots.map((s) => s.report_count),
          spots.map((s) => s.signal_report_count),
          spots.map((s) => s.speed_test_count),
          spots.map((s) => s.contributor_count),
          spots.map((s) => s.signal_quality),
          spots.map((s) => s.median_signal_dbm),
          spots.map((s) => s.download_mbps),
          spots.map((s) => s.upload_mbps),
          spots.map((s) => s.latency_ms),
          spots.map((s) => s.performance_score),
          spots.map((s) => s.overall_score),
          spots.map((s) => s.confidence_score),
          spots.map((s) => s.confidence_label),
          spots.map((s) => s.dominant_network_type),
          spots.map((s) => JSON.stringify(s.network_mix)),
          spots.map((s) => s.avg_accuracy_m),
          spots.map((s) => s.last_measurement_at),
        ]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  return spots.length;
}

export async function getMapCells(opts: {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
  carrierId: number | null;
  carrierNames: Map<number, { name: string; color: string }>;
}): Promise<{ cells: LabelledSpot[]; refreshedAt: string | null }> {
  const params: unknown[] = [opts.minLat, opts.maxLat, opts.minLng, opts.maxLng, hotspotConfig.map.maxAgeDays];
  let carrierFilter = '';
  if (opts.carrierId != null) {
    params.push(opts.carrierId);
    carrierFilter = `AND carrier_id = $${params.length}`;
  }
  params.push(hotspotConfig.map.maxCells);

  const result = await pool.query(
    `SELECT *
       FROM hotspot_coverage_cells
      WHERE center_latitude BETWEEN $1 AND $2
        AND center_longitude BETWEEN $3 AND $4
        AND last_measurement_at >= NOW() - make_interval(days => $5::int)
        ${carrierFilter}
      ORDER BY last_measurement_at DESC
      LIMIT $${params.length}`,
    params
  );

  const now = new Date();
  const spots = result.rows.map((row: any) => storedCellToSpot(row, now));
  const refreshedTimes = result.rows
    .map((row: any) => (row.refreshed_at ? new Date(row.refreshed_at).getTime() : 0))
    .filter((t: number) => t > 0);

  return {
    cells: await attachLabels(spots, opts.carrierNames),
    refreshedAt: refreshedTimes.length > 0 ? new Date(Math.max(...refreshedTimes)).toISOString() : null,
  };
}

export interface CarrierAreaSummary {
  carrier_id: number;
  carrier_name: string;
  carrier_color: string;
  cells_with_data: number;
  report_count: number;
  speed_test_count: number;
  contributor_count: number;
  average_score: number | null;
  average_signal_quality: number | null;
  median_download_mbps: number | null;
  good_cell_share: number | null;
  last_measurement_at: string | null;
  best_spots: LabelledSpot[];
}

/** Per-carrier comparison for the area around a campus. */
export async function getCarrierAreaSummaries(opts: {
  latitude: number;
  longitude: number;
  radiusM: number;
  carriers: Array<{ id: number; name: string; display_color: string }>;
}): Promise<CarrierAreaSummary[]> {
  const span = metersToDegrees(opts.radiusM, opts.latitude);
  const windowDays = hotspotConfig.map.analyticsWindowDays;
  const bbox = [opts.latitude - span.lat, opts.latitude + span.lat, opts.longitude - span.lng, opts.longitude + span.lng];

  const [totals, contributors, best] = await Promise.all([
    pool.query(
      `SELECT carrier_id,
              count(*)::int AS cells,
              sum(report_count)::int AS reports,
              sum(speed_test_count)::int AS speed_tests,
              sum(overall_score * report_count) / NULLIF(sum(report_count) FILTER (WHERE overall_score IS NOT NULL), 0) AS avg_score,
              sum(signal_quality * signal_report_count) / NULLIF(sum(signal_report_count) FILTER (WHERE signal_quality IS NOT NULL), 0) AS avg_signal,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY avg_download_mbps::float8) AS median_download,
              count(*) FILTER (WHERE overall_score >= 60)::int AS good_cells,
              count(*) FILTER (WHERE overall_score IS NOT NULL)::int AS scored_cells,
              max(last_measurement_at) AS last_measurement_at
         FROM hotspot_coverage_cells
        WHERE center_latitude BETWEEN $1 AND $2
          AND center_longitude BETWEEN $3 AND $4
          AND last_measurement_at >= NOW() - make_interval(days => $5::int)
        GROUP BY carrier_id`,
      [...bbox, windowDays]
    ),
    pool.query(
      `SELECT carrier_id, count(DISTINCT user_id)::int AS contributors
         FROM hotspot_measurements
        WHERE data_version >= 1
          AND measurement_timestamp >= NOW() - make_interval(days => $3::int)
          AND ST_DWithin(geog, ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography, $4::float8)
        GROUP BY carrier_id`,
      [opts.longitude, opts.latitude, windowDays, opts.radiusM]
    ),
    pool.query(
      `SELECT * FROM (
         SELECT c.*, row_number() OVER (
                  PARTITION BY carrier_id ORDER BY overall_score DESC, report_count DESC
                ) AS rn
           FROM hotspot_coverage_cells c
          WHERE center_latitude BETWEEN $1 AND $2
            AND center_longitude BETWEEN $3 AND $4
            AND last_measurement_at >= NOW() - make_interval(days => $5::int)
            AND overall_score IS NOT NULL
            AND confidence_label <> 'initial_report'
       ) ranked
       WHERE rn <= 3`,
      [...bbox, windowDays]
    ),
  ]);

  const now = new Date();
  const carrierNames = new Map(opts.carriers.map((c) => [c.id, { name: c.name, color: c.display_color }]));
  const bestSpots = await attachLabels(
    best.rows.map((row: any) => storedCellToSpot(row, now)),
    carrierNames
  );

  return opts.carriers.map((carrier) => {
    const t = totals.rows.find((r: any) => Number(r.carrier_id) === carrier.id);
    const c = contributors.rows.find((r: any) => Number(r.carrier_id) === carrier.id);
    const scored = t ? Number(t.scored_cells) : 0;
    return {
      carrier_id: carrier.id,
      carrier_name: carrier.name,
      carrier_color: carrier.display_color,
      cells_with_data: t ? Number(t.cells) : 0,
      report_count: t ? Number(t.reports) : 0,
      speed_test_count: t ? Number(t.speed_tests) : 0,
      contributor_count: c ? Number(c.contributors) : 0,
      average_score: t ? roundOrNull(t.avg_score) : null,
      average_signal_quality: t ? roundOrNull(t.avg_signal) : null,
      median_download_mbps: t ? fixedOrNull(t.median_download, 1) : null,
      good_cell_share: scored > 0 ? Math.round((Number(t.good_cells) / scored) * 100) : null,
      last_measurement_at: t?.last_measurement_at ? new Date(t.last_measurement_at).toISOString() : null,
      best_spots: bestSpots
        .filter((s) => s.carrier_id === carrier.id)
        .sort((a, b) => (b.overall_score ?? 0) - (a.overall_score ?? 0)),
    };
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function attachLabels(
  spots: CoverageSpot[],
  carrierNames: Map<number, { name: string; color: string }>
): Promise<LabelledSpot[]> {
  const labels = await labelCells(spots);
  return spots.map((spot) => {
    const label = labels.get(cellKey(spot.cell_x, spot.cell_y)) ?? NO_LABEL;
    const carrier = carrierNames.get(spot.carrier_id);
    return {
      ...spot,
      ...label,
      carrier_name: carrier?.name ?? null,
      carrier_color: carrier?.color ?? null,
    };
  });
}

/** Converts a hotspot_coverage_cells row back into a spot, with live freshness. */
function storedCellToSpot(row: any, now: Date): CoverageSpot {
  const lastAt = new Date(row.last_measurement_at);
  const ageMs = Math.max(0, now.getTime() - lastAt.getTime());
  const freshness = freshnessState(lastAt, now);
  const signal = roundOrNull(row.signal_quality);
  const mix = (row.network_mix ?? {}) as Record<NetworkGeneration, number>;

  return {
    id: `${row.carrier_id}:${row.cell_x}:${row.cell_y}`,
    carrier_id: Number(row.carrier_id),
    cell_x: Number(row.cell_x),
    cell_y: Number(row.cell_y),
    latitude: Number(row.center_latitude),
    longitude: Number(row.center_longitude),
    cell_size_m: hotspotConfig.grid.approxCellMeters,
    distance_m: null,
    signal_quality: signal,
    signal_label: signal != null ? qualityBand(signal) : null,
    median_signal_dbm: roundOrNull(row.median_signal_dbm),
    download_mbps: fixedOrNull(row.avg_download_mbps, 1),
    upload_mbps: fixedOrNull(row.avg_upload_mbps, 1),
    latency_ms: roundOrNull(row.avg_latency_ms),
    performance_score: roundOrNull(row.performance_score),
    overall_score: roundOrNull(row.overall_score),
    report_count: Number(row.report_count),
    signal_report_count: Number(row.signal_report_count),
    speed_test_count: Number(row.speed_test_count),
    contributor_count: Number(row.contributor_count),
    confidence_score: Number(row.confidence_score),
    confidence_label: row.confidence_label as ConfidenceLabel,
    dominant_network_type: (row.dominant_network_type as NetworkGeneration | null) ?? null,
    network_mix: {
      '2G': Number(mix['2G']) || 0,
      '3G': Number(mix['3G']) || 0,
      '4G': Number(mix['4G']) || 0,
      '5G': Number(mix['5G']) || 0,
    },
    avg_accuracy_m: roundOrNull(row.avg_accuracy_m),
    last_measurement_at: lastAt.toISOString(),
    data_age_seconds: Math.floor(ageMs / 1000),
    freshness_state: freshness,
    is_historical: freshness === 'historical',
  };
}

function numOrNull(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function roundOrNull(value: unknown): number | null {
  const n = numOrNull(value);
  return n == null ? null : Math.round(n);
}

function fixedOrNull(value: unknown, digits: number): number | null {
  const n = numOrNull(value);
  if (n == null) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
