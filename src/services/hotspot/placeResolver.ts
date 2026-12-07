/**
 * Names the place at a position: inside "Dr. Hilla Limann Hall", near
 * "Balme Library", within "University of Ghana".
 *
 * Pure functions over an in-memory list of places. placeCatalog.ts loads the
 * list (OpenStreetMap outlines from data/places plus hand-entered circles
 * from hotspot_places); osmPlaces.ts builds the OpenStreetMap part.
 *
 * Order of preference for the name:
 *   1. a building outline that contains the position (the smallest one)
 *   2. a landmark site that contains it (field, market, hall compound)
 *   3. the closest landmark within places.majorNearM
 *   4. a shop or kiosk site that contains it, or one within places.minorNearM
 *   5. the smallest large outline that contains it (an estate, the botanical
 *      gardens, a school's grounds), but not the whole campus
 * The context line ("University of Ghana", "East Legon") comes from the
 * largest campus outline that contains the position, otherwise the smallest
 * other area outline, otherwise the nearest suburb within places.areaNearM.
 */

import { hotspotConfig } from '../../config/hotspotConfig.js';

export type PlaceCategory =
  | 'hall'
  | 'hostel'
  | 'residence'
  | 'academic'
  | 'library'
  | 'food'
  | 'sport'
  | 'health'
  | 'worship'
  | 'shop'
  | 'bank'
  | 'office'
  | 'transport'
  | 'hotel'
  | 'landmark'
  | 'campus'
  | 'area';

/**
 * building: a structure someone can be inside.
 * site: an outlined compound, field, market or car park.
 * point: a mapped point without an outline.
 * area: only used for context (a whole campus, a suburb).
 */
export type PlaceKind = 'building' | 'site' | 'point' | 'area';

export type PlaceSource = 'openstreetmap' | 'unyva';

/** One place as stored in data/places/*.json. */
export interface PlaceRecord {
  /** "osm:w/123", "osm:r/45", "osm:n/6"; "db:12" for hand-entered places. */
  id: string;
  name: string;
  category: PlaceCategory;
  kind: PlaceKind;
  /** Landmarks people find their way by (halls, faculties, markets); shops are not. */
  major: boolean;
  lat: number;
  lng: number;
  area_m2: number | null;
  /** Outer rings, each a flat [lng, lat, lng, lat, ...] array. null for points and circles. */
  rings: number[][] | null;
  /** Hand-entered places are circles of this radius around lat/lng. */
  radius_m?: number | null;
}

export interface SourcedPlace extends PlaceRecord {
  source: PlaceSource;
}

interface IndexedPlace extends SourcedPlace {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  size: number;
}

export interface PlaceIndex {
  places: IndexedPlace[];
}

export interface ResolvedPlace {
  name: string;
  relation: 'inside' | 'near';
  /** 0 when inside; otherwise metres to the edge of the place. */
  distance_m: number;
  category: PlaceCategory;
  source: PlaceSource;
}

export interface PlaceLookup {
  place: ResolvedPlace | null;
  /** Wider context: the campus or suburb. Never the same as place.name. */
  area: string | null;
}

const M_PER_DEG = 111_320;

export function buildPlaceIndex(places: SourcedPlace[]): PlaceIndex {
  const indexed: IndexedPlace[] = [];
  for (const p of places) {
    if (!p?.name || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    let minLat = p.lat;
    let maxLat = p.lat;
    let minLng = p.lng;
    let maxLng = p.lng;
    if (p.rings) {
      for (const ring of p.rings) {
        for (let i = 0; i + 1 < ring.length; i += 2) {
          minLng = Math.min(minLng, ring[i]);
          maxLng = Math.max(maxLng, ring[i]);
          minLat = Math.min(minLat, ring[i + 1]);
          maxLat = Math.max(maxLat, ring[i + 1]);
        }
      }
    } else if (p.radius_m) {
      const dLat = p.radius_m / M_PER_DEG;
      const dLng = p.radius_m / (M_PER_DEG * Math.cos((p.lat * Math.PI) / 180));
      minLat -= dLat;
      maxLat += dLat;
      minLng -= dLng;
      maxLng += dLng;
    }
    const size = p.area_m2 ?? (p.radius_m ? Math.PI * p.radius_m * p.radius_m : 0);
    indexed.push({ ...p, minLat, maxLat, minLng, maxLng, size });
  }
  return { places: indexed };
}

/** Distance from the origin (0, 0) to the segment a–b, in the same units. */
function segmentDistance(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/**
 * Metres from a position to a place: 0 when the position is inside its
 * outline (or circle), otherwise the distance to its edge or point.
 */
export function distanceToPlace(
  place: Pick<PlaceRecord, 'lat' | 'lng' | 'rings' | 'radius_m'>,
  latitude: number,
  longitude: number
): number {
  // Local flat projection around the position; accurate to well under a metre
  // at these distances.
  const kx = M_PER_DEG * Math.cos((latitude * Math.PI) / 180);
  const ky = M_PER_DEG;

  if (place.rings && place.rings.length > 0) {
    let inside = false;
    let nearest = Infinity;
    for (const ring of place.rings) {
      const n = Math.floor(ring.length / 2);
      if (n < 3) continue;
      let ringInside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = (ring[2 * i] - longitude) * kx;
        const yi = (ring[2 * i + 1] - latitude) * ky;
        const xj = (ring[2 * j] - longitude) * kx;
        const yj = (ring[2 * j + 1] - latitude) * ky;
        if (yi > 0 !== yj > 0 && 0 < ((xj - xi) * -yi) / (yj - yi) + xi) ringInside = !ringInside;
        nearest = Math.min(nearest, segmentDistance(xi, yi, xj, yj));
      }
      if (ringInside) inside = true;
    }
    if (inside) return 0;
    if (Number.isFinite(nearest)) return nearest;
  }

  const d = Math.hypot((place.lng - longitude) * kx, (place.lat - latitude) * ky);
  return place.radius_m ? Math.max(0, d - place.radius_m) : d;
}

export function resolvePlace(index: PlaceIndex, latitude: number, longitude: number): PlaceLookup {
  const cfg = hotspotConfig.places;
  const reach = Math.max(cfg.majorNearM, cfg.minorNearM);
  const cosLat = Math.cos((latitude * Math.PI) / 180);
  const padLat = reach / M_PER_DEG;
  const padLng = reach / (M_PER_DEG * cosLat);
  const areaPadLat = cfg.areaNearM / M_PER_DEG;
  const areaPadLng = cfg.areaNearM / (M_PER_DEG * cosLat);

  let insideBuilding: IndexedPlace | null = null;
  let insideMajorSite: IndexedPlace | null = null;
  let insideMinorSite: IndexedPlace | null = null;
  let nearMajor: { p: IndexedPlace; d: number } | null = null;
  let nearMinor: { p: IndexedPlace; d: number } | null = null;
  let campusArea: IndexedPlace | null = null;
  let otherArea: IndexedPlace | null = null;
  let smallestArea: IndexedPlace | null = null;
  let nearestAreaPoint: { p: IndexedPlace; d: number } | null = null;

  const smaller = (a: IndexedPlace | null, b: IndexedPlace) => (!a || b.size < a.size ? b : a);

  for (const p of index.places) {
    if (p.kind === 'area') {
      if (p.rings) {
        if (latitude < p.minLat || latitude > p.maxLat || longitude < p.minLng || longitude > p.maxLng) continue;
        if (distanceToPlace(p, latitude, longitude) > 0) continue;
        smallestArea = smaller(smallestArea, p);
        if (p.category === 'campus') {
          if (!campusArea || p.size > campusArea.size) campusArea = p;
        } else {
          otherArea = smaller(otherArea, p);
        }
      } else {
        if (Math.abs(p.lat - latitude) > areaPadLat || Math.abs(p.lng - longitude) > areaPadLng) continue;
        const d = distanceToPlace(p, latitude, longitude);
        if (d <= cfg.areaNearM && (!nearestAreaPoint || d < nearestAreaPoint.d)) nearestAreaPoint = { p, d };
      }
      continue;
    }

    if (
      latitude < p.minLat - padLat ||
      latitude > p.maxLat + padLat ||
      longitude < p.minLng - padLng ||
      longitude > p.maxLng + padLng
    ) {
      continue;
    }

    const d = distanceToPlace(p, latitude, longitude);
    if (d === 0 && p.kind === 'building') {
      insideBuilding = smaller(insideBuilding, p);
    } else if (d === 0 && p.kind === 'site') {
      if (p.major) insideMajorSite = smaller(insideMajorSite, p);
      else insideMinorSite = smaller(insideMinorSite, p);
    } else if (p.major) {
      if (d <= cfg.majorNearM && (!nearMajor || d < nearMajor.d)) nearMajor = { p, d };
    } else if (d <= cfg.minorNearM && (!nearMinor || d < nearMinor.d)) {
      nearMinor = { p, d };
    }
  }

  const inside = (p: IndexedPlace): ResolvedPlace => ({
    name: p.name,
    relation: 'inside',
    distance_m: 0,
    category: p.category,
    source: p.source,
  });
  const near = ({ p, d }: { p: IndexedPlace; d: number }): ResolvedPlace => ({
    name: p.name,
    relation: 'near',
    distance_m: Math.round(d),
    category: p.category,
    source: p.source,
  });

  const place = insideBuilding
    ? inside(insideBuilding)
    : insideMajorSite
      ? inside(insideMajorSite)
      : nearMajor
        ? near(nearMajor)
        : insideMinorSite
          ? inside(insideMinorSite)
          : nearMinor
            ? near(nearMinor)
            : smallestArea && smallestArea !== campusArea
              ? inside(smallestArea)
              : null;

  const areaCandidates = [campusArea?.name, otherArea?.name, nearestAreaPoint?.p.name];
  const area = areaCandidates.find((name) => name && name !== place?.name) ?? null;

  return { place, area };
}
