import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { assembleRings, buildPlaces, classifyTags, type OverpassElement } from '../../src/services/hotspot/osmPlaces.js';
import {
  buildPlaceIndex,
  distanceToPlace,
  resolvePlace,
  type PlaceRecord,
  type SourcedPlace,
} from '../../src/services/hotspot/placeResolver.js';
import { loadBundledPlaces } from '../../src/services/hotspot/placeCatalog.js';

// A ~40 m x 40 m square around (lat, lng), as an OSM closed way geometry.
function square(lat: number, lng: number, halfM = 20) {
  const dLat = halfM / 111_320;
  const dLng = halfM / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [
    { lat: lat - dLat, lon: lng - dLng },
    { lat: lat - dLat, lon: lng + dLng },
    { lat: lat + dLat, lon: lng + dLng },
    { lat: lat + dLat, lon: lng - dLng },
    { lat: lat - dLat, lon: lng - dLng },
  ];
}

const metresNorth = (lat: number, m: number) => lat + m / 111_320;

const HALL = { lat: 5.6375, lng: -0.1846 };

function place(p: Partial<PlaceRecord> & Pick<PlaceRecord, 'name' | 'lat' | 'lng'>): SourcedPlace {
  return {
    id: `t:${p.name}`,
    category: 'landmark',
    kind: 'point',
    major: true,
    area_m2: null,
    rings: null,
    source: 'openstreetmap',
    ...p,
  };
}

function ringOf(points: Array<{ lat: number; lon: number }>): number[] {
  return points.flatMap((pt) => [pt.lon, pt.lat]);
}

test('classifyTags keeps halls, landmarks and shops apart and skips street furniture', () => {
  assert.deepEqual(classifyTags({ name: 'Dr. Hilla Limann Hall', building: 'dormitory' }), { category: 'hall', major: true });
  assert.deepEqual(classifyTags({ name: 'Commonwealth Hall', tourism: 'hostel' }), { category: 'hall', major: true });
  assert.deepEqual(classifyTags({ name: 'Pentagon Block A', tourism: 'hostel' }), { category: 'hostel', major: true });
  assert.deepEqual(classifyTags({ name: 'Night Market', amenity: 'marketplace' }), { category: 'food', major: true });
  assert.deepEqual(classifyTags({ name: 'Samsung shop', shop: 'supermarket' }), { category: 'shop', major: false });
  assert.deepEqual(classifyTags({ name: 'University of Ghana', amenity: 'university' }), { category: 'campus', major: true });
  assert.equal(classifyTags({ name: 'HIlla Limann', amenity: 'fountain' }), null);
  assert.equal(classifyTags({ name: 'ATM', amenity: 'atm' }), null);
  assert.equal(classifyTags({ name: 'generator' }), null);
  assert.equal(classifyTags({ amenity: 'library' }), null);
  assert.equal(classifyTags({ name: 'Okponglo', place: 'suburb' })?.context, true);
});

test('assembleRings joins split multipolygon outers into one closed ring', () => {
  const [a, b, c, d] = square(HALL.lat, HALL.lng);
  const rings = assembleRings([
    [a, b, c],
    [a, d, c], // second half, drawn the other way round
  ]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 5);
  assert.deepEqual(rings[0][0], rings[0][4]);
});

test('buildPlaces outlines buildings, keeps relations, and drops duplicate pins', () => {
  const elements: OverpassElement[] = [
    { type: 'way', id: 1, tags: { name: 'Volta Hall', building: 'dormitory' }, geometry: square(5.6518, -0.1895) },
    // Pin with the same name inside the outline: dropped.
    { type: 'node', id: 2, lat: 5.6518, lon: -0.1895, tags: { name: 'Volta Hall', tourism: 'hostel' } },
    {
      type: 'relation',
      id: 3,
      tags: { name: 'Dr. Hilla Limann Hall', building: 'dormitory', type: 'multipolygon' },
      members: [{ type: 'way', ref: 10, role: 'outer', geometry: square(HALL.lat, HALL.lng) }],
    },
    { type: 'node', id: 4, lat: 5.6375, lon: -0.18465, tags: { name: 'HIlla Limann', amenity: 'fountain' } },
    { type: 'node', id: 5, lat: 5.6376, lon: -0.1849, tags: { name: 'Laundry Hub', shop: 'laundry' } },
    // Open way (not a polygon): skipped.
    { type: 'way', id: 6, tags: { name: 'Path', leisure: 'track' }, geometry: square(5.64, -0.18).slice(0, 3) },
  ];

  const places = buildPlaces(elements);
  const names = places.map((p) => `${p.id} ${p.name} ${p.kind}`);
  assert.deepEqual(names, [
    'osm:n/5 Laundry Hub point',
    'osm:r/3 Dr. Hilla Limann Hall building',
    'osm:w/1 Volta Hall building',
  ]);
  const hall = places.find((p) => p.id === 'osm:r/3')!;
  assert.ok(hall.area_m2! > 1400 && hall.area_m2! < 1800, `area ${hall.area_m2}`);
  assert.equal(distanceToPlace(hall, HALL.lat, HALL.lng), 0);
});

test('resolvePlace: inside a building wins, then nearby landmarks, then shops', () => {
  const hall = place({
    name: 'Dr. Hilla Limann Hall',
    category: 'hall',
    kind: 'building',
    lat: HALL.lat,
    lng: HALL.lng,
    area_m2: 1600,
    rings: [ringOf(square(HALL.lat, HALL.lng))],
  });
  const kiosk = place({ name: 'Aunty Nancy shop', category: 'shop', major: false, lat: metresNorth(HALL.lat, 45), lng: HALL.lng });
  const campus = place({
    name: 'University of Ghana',
    category: 'campus',
    kind: 'area',
    lat: HALL.lat,
    lng: HALL.lng,
    area_m2: 10_000_000,
    rings: [ringOf(square(HALL.lat, HALL.lng, 2000))],
  });
  const suburb = place({ name: 'Okponglo', category: 'area', kind: 'area', major: false, lat: 5.64, lng: -0.17 });
  const index = buildPlaceIndex([hall, kiosk, campus, suburb]);

  const inside = resolvePlace(index, HALL.lat, HALL.lng);
  assert.equal(inside.place?.name, 'Dr. Hilla Limann Hall');
  assert.equal(inside.place?.relation, 'inside');
  assert.equal(inside.area, 'University of Ghana');

  // 40 m north of the hall's edge and 5 m from the kiosk: the landmark names it.
  const between = resolvePlace(index, metresNorth(HALL.lat, 60), HALL.lng);
  assert.equal(between.place?.name, 'Dr. Hilla Limann Hall');
  assert.equal(between.place?.relation, 'near');
  assert.ok(Math.abs(between.place!.distance_m - 40) <= 1, `distance ${between.place?.distance_m}`);

  // 200 m away: too far for the hall, kiosk still 155 m away: nothing, but campus context.
  const far = resolvePlace(index, metresNorth(HALL.lat, 200), HALL.lng);
  assert.equal(far.place, null);
  assert.equal(far.area, 'University of Ghana');

  // Off campus (east of the 4 km campus square): the nearest suburb gives the context.
  const offCampus = resolvePlace(index, 5.64, -0.16);
  assert.equal(offCampus.place, null);
  assert.equal(offCampus.area, 'Okponglo');
});

test('resolvePlace: a shop names the spot only when close and no landmark is near', () => {
  const kiosk = place({ name: 'Didi Jollof', category: 'food', major: false, lat: HALL.lat, lng: HALL.lng });
  const index = buildPlaceIndex([kiosk]);
  assert.equal(resolvePlace(index, metresNorth(HALL.lat, 20), HALL.lng).place?.name, 'Didi Jollof');
  assert.equal(resolvePlace(index, metresNorth(HALL.lat, 50), HALL.lng).place, null);
});

test('resolvePlace: hand-entered circles work alongside outlines', () => {
  const circle = place({ name: 'Unyva Booth', kind: 'site', lat: HALL.lat, lng: HALL.lng, radius_m: 30, area_m2: 2827 });
  const index = buildPlaceIndex([{ ...circle, source: 'unyva' }]);
  const r = resolvePlace(index, metresNorth(HALL.lat, 20), HALL.lng);
  assert.equal(r.place?.name, 'Unyva Booth');
  assert.equal(r.place?.relation, 'inside');
  assert.equal(r.place?.source, 'unyva');
});

test('bundled University of Ghana catalogue names real halls', () => {
  const { places, attributions } = loadBundledPlaces(path.resolve(process.cwd(), 'data', 'places'));
  assert.ok(places.length > 500, `only ${places.length} places`);
  assert.ok(attributions.includes('© OpenStreetMap contributors'));
  const index = buildPlaceIndex(places);

  // Position from a device test at Limann Hall (±46 m GPS).
  const limann = resolvePlace(index, 5.637372, -0.184633);
  assert.equal(limann.place?.name, 'Dr. Hilla Limann Hall');
  assert.equal(limann.area, 'University of Ghana');

  assert.equal(resolvePlace(index, 5.650902, -0.192649).place?.name, 'Commonwealth Hall');
  assert.equal(resolvePlace(index, 5.652012, -0.187048).place?.name, 'The Balme Library');
});
