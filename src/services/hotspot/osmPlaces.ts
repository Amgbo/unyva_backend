/**
 * Turns an Overpass API response (`out tags geom`) into the place catalogue
 * the server reads from data/places/*.json. Used by
 * scripts/fetch-campus-places.ts; the server itself never calls OpenStreetMap.
 *
 * Map data © OpenStreetMap contributors, available under the Open Database
 * License (ODbL 1.0): https://www.openstreetmap.org/copyright
 */

import { hotspotConfig } from '../../config/hotspotConfig.js';
import { distanceToPlace, type PlaceCategory, type PlaceKind, type PlaceRecord } from './placeResolver.js';

type LatLon = { lat: number; lon: number };

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  geometry?: Array<LatLon | null>;
  members?: Array<{ type: string; ref: number; role: string; geometry?: Array<LatLon | null> }>;
}

export interface Classification {
  category: PlaceCategory;
  major: boolean;
  /** Only ever used as context (suburbs, neighbourhoods, residential areas). */
  context?: boolean;
}

/** Things that have a name but are not places anyone is "at". */
const SKIPPED_AMENITIES = new Set([
  'atm', 'bench', 'bicycle_parking', 'bbq', 'charging_station', 'clock', 'compressed_air', 'drinking_water',
  'fountain', 'grit_bin', 'hunting_stand', 'letter_box', 'loading_dock', 'motorcycle_parking', 'parking_entrance',
  'parking_space', 'post_box', 'recycling', 'shelter', 'telephone', 'toilets', 'vending_machine', 'waste_basket',
  'waste_disposal', 'water_point',
]);

const AREA_PLACES = new Set([
  'suburb', 'neighbourhood', 'quarter', 'village', 'town', 'hamlet', 'locality', 'city', 'city_block', 'borough',
]);

const HALL_NAME = /\b(hall|annex)\b/i;

const major = (category: PlaceCategory): Classification => ({ category, major: true });
const minor = (category: PlaceCategory): Classification => ({ category, major: false });

export function classifyTags(tags: Record<string, string> | undefined): Classification | null {
  if (!tags?.name) return null;
  const name = tags.name;
  const building = tags.building && tags.building !== 'no' ? tags.building : null;
  const { amenity, leisure, tourism, shop, office, healthcare, historic, landuse, place } = tags;

  if (place) {
    if (AREA_PLACES.has(place)) return { category: 'area', major: false, context: true };
    if (place === 'square') return major('landmark');
  }

  if (amenity && !SKIPPED_AMENITIES.has(amenity)) {
    switch (amenity) {
      case 'university':
      case 'college':
      case 'school':
      case 'kindergarten':
        return building ? major('academic') : major('campus');
      case 'library':
        return major('library');
      case 'hospital':
      case 'clinic':
        return major('health');
      case 'doctors':
      case 'dentist':
      case 'pharmacy':
      case 'veterinary':
        return minor('health');
      case 'place_of_worship':
      case 'monastery':
        return major('worship');
      case 'food_court':
      case 'marketplace':
      case 'canteen':
        return major('food');
      case 'restaurant':
      case 'fast_food':
      case 'cafe':
      case 'ice_cream':
      case 'bar':
      case 'pub':
      case 'biergarten':
      case 'nightclub':
        return minor('food');
      case 'bank':
      case 'bureau_de_change':
      case 'money_transfer':
      case 'payment_centre':
        return minor('bank');
      case 'bus_station':
        return major('transport');
      case 'fuel':
      case 'taxi':
      case 'parking':
      case 'car_wash':
      case 'car_rental':
        return minor('transport');
      case 'police':
      case 'fire_station':
      case 'post_office':
      case 'townhall':
      case 'courthouse':
      case 'community_centre':
      case 'arts_centre':
      case 'theatre':
      case 'cinema':
      case 'conference_centre':
      case 'events_venue':
      case 'exhibition_centre':
      case 'studio':
      case 'research_institute':
      case 'social_centre':
      case 'training':
        return major('landmark');
      case 'internet_cafe':
        return minor('shop');
      default:
        return minor('landmark');
    }
  }

  if (tourism) {
    switch (tourism) {
      case 'hostel':
        return major(HALL_NAME.test(name) ? 'hall' : 'hostel');
      case 'hotel':
        return major('hotel');
      case 'guest_house':
      case 'motel':
      case 'apartment':
      case 'chalet':
        return minor('hotel');
      case 'museum':
      case 'attraction':
      case 'gallery':
      case 'zoo':
      case 'theme_park':
        return major('landmark');
      case 'viewpoint':
        return minor('landmark');
    }
  }

  if (leisure) {
    switch (leisure) {
      case 'stadium':
      case 'sports_centre':
      case 'sports_hall':
      case 'pitch':
      case 'track':
      case 'swimming_pool':
        return major('sport');
      case 'fitness_centre':
      case 'fitness_station':
        return minor('sport');
      case 'park':
      case 'garden':
      case 'nature_reserve':
      case 'common':
        return major('landmark');
      default:
        return minor('landmark');
    }
  }

  if (healthcare) return major('health');
  if (historic) return major('landmark');

  if (office) {
    return ['government', 'educational_institution', 'research', 'university', 'ngo', 'diplomatic'].includes(office)
      ? major('landmark')
      : minor('office');
  }

  if (shop) return shop === 'mall' || shop === 'department_store' ? major('shop') : minor('shop');

  if (building) {
    switch (building) {
      case 'dormitory':
        return major(HALL_NAME.test(name) ? 'hall' : 'hostel');
      case 'university':
      case 'college':
      case 'school':
      case 'kindergarten':
        return major('academic');
      case 'hospital':
        return major('health');
      case 'church':
      case 'mosque':
      case 'cathedral':
      case 'chapel':
      case 'temple':
      case 'synagogue':
      case 'religious':
        return major('worship');
      case 'stadium':
      case 'sports_hall':
      case 'sports_centre':
      case 'grandstand':
        return major('sport');
      case 'apartments':
      case 'residential':
      case 'house':
      case 'detached':
      case 'bungalow':
      case 'semidetached_house':
      case 'terrace':
        return major('residence');
      case 'commercial':
      case 'retail':
      case 'kiosk':
      case 'supermarket':
        return minor('shop');
      case 'office':
      case 'industrial':
      case 'warehouse':
        return minor('office');
      case 'roof':
      case 'shed':
      case 'garage':
      case 'garages':
      case 'carport':
      case 'service':
      case 'toilets':
      case 'transformer_tower':
        return null;
      default:
        // building=yes / public / civic / government and the like: a named
        // building is usually a landmark on campus.
        return major('landmark');
    }
  }

  if (landuse) {
    switch (landuse) {
      // Named estates and compounds; large ones only give context (see buildPlaces).
      case 'residential':
        return major('residence');
      case 'commercial':
      case 'retail':
      case 'mixed':
        return major('landmark');
      case 'education':
      case 'institutional':
        return major('campus');
      case 'religious':
        return major('worship');
      case 'recreation_ground':
        return major('sport');
      case 'cemetery':
        return major('landmark');
      default:
        return minor('landmark');
    }
  }

  if (tags.sport) return minor('sport');
  if (tags.craft) return minor('shop');
  return null;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

type Ring = LatLon[];

const samePoint = (a: LatLon, b: LatLon) => a.lat === b.lat && a.lon === b.lon;
const isClosed = (ring: Ring) => ring.length >= 4 && samePoint(ring[0], ring[ring.length - 1]);

function cleanPoints(points: Array<LatLon | null> | undefined): LatLon[] {
  return (points ?? []).filter(
    (p): p is LatLon => p != null && Number.isFinite(p.lat) && Number.isFinite(p.lon)
  );
}

/** Joins outer member ways of a multipolygon into closed rings. */
export function assembleRings(segments: Ring[]): Ring[] {
  const open = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings: Ring[] = [];

  while (open.length > 0) {
    let ring = open.shift()!;
    let guard = 0;
    while (!isClosed(ring) && guard++ < 10_000) {
      const end = ring[ring.length - 1];
      const idx = open.findIndex((s) => samePoint(s[0], end) || samePoint(s[s.length - 1], end));
      if (idx < 0) break;
      const seg = open.splice(idx, 1)[0];
      ring = ring.concat(samePoint(seg[0], end) ? seg.slice(1) : seg.slice(0, -1).reverse());
    }
    if (isClosed(ring)) rings.push(ring);
  }

  return rings;
}

function ringAreaM2(ring: Ring): number {
  const lat0 = ring[0].lat;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 111_320;
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j].lon * kx) * (ring[i].lat * ky) - (ring[i].lon * kx) * (ring[j].lat * ky);
  }
  return Math.abs(sum / 2);
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

const OUTLINE_ROLES = new Set(['outer', '', 'outline', 'perimeter']);

function polygonRings(el: OverpassElement): Ring[] {
  if (el.type === 'way') {
    const ring = cleanPoints(el.geometry);
    return isClosed(ring) ? [ring] : [];
  }
  if (el.type === 'relation') {
    // multipolygon: outer; type=building: outline; type=site: perimeter.
    const outers = (el.members ?? [])
      .filter((m) => m.type === 'way' && OUTLINE_ROLES.has(m.role))
      .map((m) => cleanPoints(m.geometry));
    return assembleRings(outers);
  }
  return [];
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(the|dr) /, '')
    .trim();
}

function cleanName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function buildPlaces(elements: OverpassElement[]): PlaceRecord[] {
  const cfg = hotspotConfig.places;
  const places: PlaceRecord[] = [];

  for (const el of elements) {
    const cls = classifyTags(el.tags);
    if (!cls) continue;
    const name = cleanName(el.tags!.name);
    if (!name) continue;
    const id = `osm:${el.type[0]}/${el.id}`;

    if (el.type === 'node') {
      if (!Number.isFinite(el.lat) || !Number.isFinite(el.lon)) continue;
      places.push({
        id,
        name,
        category: cls.category,
        kind: cls.context ? 'area' : 'point',
        major: cls.major,
        lat: round6(el.lat!),
        lng: round6(el.lon!),
        area_m2: null,
        rings: null,
      });
      continue;
    }

    const rings = polygonRings(el);
    if (rings.length === 0) continue;

    const area = rings.reduce((sum, r) => sum + ringAreaM2(r), 0);
    const largest = rings.reduce((a, b) => (ringAreaM2(b) > ringAreaM2(a) ? b : a));
    const vertices = largest.slice(0, -1);
    const lat = vertices.reduce((s, p) => s + p.lat, 0) / vertices.length;
    const lng = vertices.reduce((s, p) => s + p.lon, 0) / vertices.length;

    const isBuilding = Boolean(el.tags!.building && el.tags!.building !== 'no');
    let kind: PlaceKind;
    if (cls.context) kind = 'area';
    else if (isBuilding) kind = 'building';
    else if (cls.category === 'campus') kind = area > cfg.maxCampusSiteAreaM2 ? 'area' : 'site';
    else kind = area > cfg.maxSiteAreaM2 ? 'area' : 'site';

    places.push({
      id,
      name,
      category: cls.category,
      kind,
      major: cls.major,
      lat: round6(lat),
      lng: round6(lng),
      area_m2: Math.round(area),
      rings: rings.map((r) => r.flatMap((p) => [round6(p.lon), round6(p.lat)])),
    });
  }

  return dedupe(places).sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Drops points that repeat a nearby outline of the same name (a "Volta Hall"
 * pin next to the Volta Hall building), and repeated points of one name.
 */
function dedupe(places: PlaceRecord[]): PlaceRecord[] {
  const byName = new Map<string, PlaceRecord[]>();
  for (const p of places) {
    const key = normalizeName(p.name);
    const list = byName.get(key) ?? [];
    list.push(p);
    byName.set(key, list);
  }

  const keep: PlaceRecord[] = [];
  for (const group of byName.values()) {
    const shapes = group.filter((p) => p.rings);
    const points: PlaceRecord[] = [];
    for (const p of group) {
      if (p.rings) {
        keep.push(p);
        continue;
      }
      const coveredByShape = shapes.some((s) => distanceToPlace(s, p.lat, p.lng) <= 100);
      const repeatsPoint = points.some((q) => distanceToPlace(q, p.lat, p.lng) <= 30);
      if (!coveredByShape && !repeatsPoint) {
        points.push(p);
        keep.push(p);
      }
    }
  }
  return keep;
}
