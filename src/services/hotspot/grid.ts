/**
 * Fixed coverage grid. A cell is identified by (cell_x, cell_y):
 *   cell_x = floor(longitude / size), cell_y = floor(latitude / size)
 * The SQL in coverageService.ts uses the same formula; keep them identical.
 */

import { hotspotConfig } from '../../config/hotspotConfig.js';

export interface GridCell {
  x: number;
  y: number;
}

const EARTH_RADIUS_M = 6_371_000;

export function cellForPoint(
  latitude: number,
  longitude: number,
  size: number = hotspotConfig.grid.cellDegrees
): GridCell {
  return { x: Math.floor(longitude / size), y: Math.floor(latitude / size) };
}

/** Centre of a cell. Public responses use this instead of anyone's exact position. */
export function cellCenter(
  x: number,
  y: number,
  size: number = hotspotConfig.grid.cellDegrees
): { latitude: number; longitude: number } {
  return {
    latitude: roundCoordinate((y + 0.5) * size),
    longitude: roundCoordinate((x + 0.5) * size),
  };
}

export function cellKey(x: number, y: number): string {
  return `${x}:${y}`;
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Half the diagonal of a cell, in metres (rounded up). */
export function cellHalfDiagonalMeters(): number {
  return Math.ceil((hotspotConfig.grid.approxCellMeters * Math.SQRT2) / 2);
}

/** Degrees of latitude/longitude spanned by `meters` around `latitude`. */
export function metersToDegrees(meters: number, latitude: number): { lat: number; lng: number } {
  const lat = meters / 111_320;
  const lng = meters / (111_320 * Math.max(0.01, Math.cos((latitude * Math.PI) / 180)));
  return { lat, lng };
}

function roundCoordinate(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
