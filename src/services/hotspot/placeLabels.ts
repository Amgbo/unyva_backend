/**
 * Human-readable names for coverage cells, in priority order:
 *   1. the place catalogue (OpenStreetMap outlines + hand-entered places):
 *      "Dr. Hilla Limann Hall", or "Near Balme Library" with a distance
 *   2. a stored reverse-geocoded name, marked as approximate
 *   3. no name (the app describes the spot by direction and distance)
 * Google is only called from the background job, never during a request.
 */

import { pool } from '../../db.js';
import { hotspotConfig } from '../../config/hotspotConfig.js';
import { resolveReverseGeocode } from '../google/reverseGeocodeService.js';
import { cellKey } from './grid.js';
import { getPlaceIndex } from './placeCatalog.js';
import { resolvePlace } from './placeResolver.js';

export type LabelSource = 'campus_place' | 'reverse_geocode' | 'none';

export interface SpotLabel {
  label: string | null;
  label_source: LabelSource;
  is_approximate_label: boolean;
  /** For catalogue names: whether the cell centre is inside the place or near it. */
  place_relation: 'inside' | 'near' | null;
  /** For "near" names: metres from the cell centre to the place. */
  label_distance_m: number | null;
  /** Campus or suburb around the cell, e.g. "University of Ghana". */
  area_label: string | null;
}

export const NO_LABEL: SpotLabel = {
  label: null,
  label_source: 'none',
  is_approximate_label: false,
  place_relation: null,
  label_distance_m: null,
  area_label: null,
};

/** Labels for many cells at once: catalogue names live, geocoded names from the cache table. */
export async function labelCells(
  cells: Array<{ cell_x: number; cell_y: number; latitude: number; longitude: number }>
): Promise<Map<string, SpotLabel>> {
  const labels = new Map<string, SpotLabel>();
  if (cells.length === 0) return labels;

  const index = await getPlaceIndex();
  const needLookup: Array<{ x: number; y: number; area: string | null }> = [];

  for (const cell of cells) {
    const key = cellKey(cell.cell_x, cell.cell_y);
    if (labels.has(key)) continue;
    const { place, area } = resolvePlace(index, cell.latitude, cell.longitude);
    if (place) {
      labels.set(key, {
        label: place.name,
        label_source: 'campus_place',
        is_approximate_label: false,
        place_relation: place.relation,
        label_distance_m: place.relation === 'near' ? place.distance_m : null,
        area_label: area,
      });
    } else {
      labels.set(key, { ...NO_LABEL, area_label: area });
      needLookup.push({ x: cell.cell_x, y: cell.cell_y, area });
    }
  }

  if (needLookup.length > 0) {
    try {
      const result = await pool.query(
        `SELECT l.cell_x, l.cell_y, l.label
           FROM hotspot_location_labels l
           JOIN unnest($1::int[], $2::int[]) AS c(x, y) ON l.cell_x = c.x AND l.cell_y = c.y
          WHERE l.label IS NOT NULL`,
        [needLookup.map((c) => c.x), needLookup.map((c) => c.y)]
      );
      for (const row of result.rows) {
        const key = cellKey(Number(row.cell_x), Number(row.cell_y));
        labels.set(key, {
          ...NO_LABEL,
          label: row.label,
          label_source: 'reverse_geocode',
          is_approximate_label: true,
          area_label: labels.get(key)?.area_label ?? null,
        });
      }
    } catch (err) {
      console.warn('[Hotspot][Labels] Label lookup failed:', (err as Error)?.message ?? err);
    }
  }

  return labels;
}

/**
 * Background job step: reverse-geocode a few cells the catalogue cannot name
 * and that have no (recent) stored name. Failures are stored as 'none' and
 * retried later. Does nothing without a Google Maps key.
 */
export async function resolveMissingLabels(): Promise<number> {
  const { labelLookupsPerRun, labelRetryAfterHours, labelTtlDays } = hotspotConfig.job;

  const candidates = await pool.query(
    `SELECT c.cell_x, c.cell_y, c.center_latitude, c.center_longitude
       FROM (
         SELECT DISTINCT ON (cell_x, cell_y) cell_x, cell_y, center_latitude, center_longitude, last_measurement_at
           FROM hotspot_coverage_cells
          ORDER BY cell_x, cell_y, last_measurement_at DESC
       ) c
       LEFT JOIN hotspot_location_labels l ON l.cell_x = c.cell_x AND l.cell_y = c.cell_y
      WHERE l.cell_x IS NULL
         OR (l.label_source = 'none' AND l.resolved_at < NOW() - make_interval(hours => $1))
         OR l.resolved_at < NOW() - make_interval(days => $2)
      ORDER BY c.last_measurement_at DESC
      LIMIT 200`,
    [labelRetryAfterHours, labelTtlDays]
  );

  const index = await getPlaceIndex();
  const toResolve = candidates.rows
    .filter((r: any) => !resolvePlace(index, Number(r.center_latitude), Number(r.center_longitude)).place)
    .slice(0, labelLookupsPerRun);

  let resolved = 0;
  for (const row of toResolve) {
    const lat = Number(row.center_latitude);
    const lng = Number(row.center_longitude);
    let label: string | null = null;
    try {
      const geo = await resolveReverseGeocode(lat, lng);
      label = geo?.place_name || geo?.formatted_address || null;
    } catch (err) {
      console.warn('[Hotspot][Labels] Reverse geocoding failed:', (err as Error)?.message ?? err);
    }

    await pool.query(
      `INSERT INTO hotspot_location_labels (cell_x, cell_y, label, label_source, resolved_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (cell_x, cell_y)
       DO UPDATE SET label = EXCLUDED.label, label_source = EXCLUDED.label_source, resolved_at = NOW()`,
      [row.cell_x, row.cell_y, label, label ? 'reverse_geocode' : 'none']
    );
    if (label) resolved++;
  }

  return resolved;
}
