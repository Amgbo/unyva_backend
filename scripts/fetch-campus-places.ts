/**
 * Builds the campus place catalogue (data/places/<campus>.json) from
 * OpenStreetMap. The server reads these files at start-up to name places
 * ("Dr. Hilla Limann Hall"); it never calls OpenStreetMap itself.
 *
 *   npm run places:fetch                          fetch every campus below
 *   npm run places:fetch -- --campus ug-legon     fetch one campus
 *   npm run places:fetch -- --campus ug-legon --from saved-overpass.json
 *                                                 build from a saved Overpass response
 *
 * Commit the JSON files it writes. Re-run it now and then (or after fixing a
 * building in OpenStreetMap) to pick up changes.
 *
 * Map data © OpenStreetMap contributors, ODbL 1.0. The app credits it on the
 * About screen; keep that credit while these files are used.
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildPlaces, type OverpassElement } from '../src/services/hotspot/osmPlaces.js';
import type { PlaceCatalogFile } from '../src/services/hotspot/placeCatalog.js';

interface CampusArea {
  id: string;
  name: string;
  /** south, west, north, east: the campus outline plus ~600 m for nearby hostels. */
  bbox: [number, number, number, number];
}

const CAMPUSES: CampusArea[] = [
  { id: 'ug-legon', name: 'University of Ghana, Legon', bbox: [5.62, -0.211, 5.673, -0.163] },
];

const OVERPASS_URL = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const OUT_DIR = path.resolve(process.cwd(), 'data', 'places');

function overpassQuery([s, w, n, e]: CampusArea['bbox']): string {
  // Everything with a name except roads, routes and administrative boundaries.
  // "body" (not "tags") is needed so relations come with their member ways.
  return `[out:json][timeout:120];
(nwr["name"][!"highway"][!"route"][!"boundary"][!"admin_level"](${s},${w},${n},${e}););
out body geom;`;
}

async function fetchElements(campus: CampusArea): Promise<OverpassElement[]> {
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'campus-places-fetch/1.0' },
    body: new URLSearchParams({ data: overpassQuery(campus.bbox) }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`Overpass answered ${res.status} ${res.statusText}`);
  const json: any = await res.json();
  return Array.isArray(json?.elements) ? json.elements : [];
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const only = argValue('--campus');
  const from = argValue('--from');
  const campuses = only ? CAMPUSES.filter((c) => c.id === only) : CAMPUSES;
  if (campuses.length === 0) throw new Error(`Unknown campus "${only}". Known: ${CAMPUSES.map((c) => c.id).join(', ')}`);
  if (from && campuses.length !== 1) throw new Error('--from needs --campus');

  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const campus of campuses) {
    const elements = from
      ? (JSON.parse(fs.readFileSync(path.resolve(from), 'utf8')).elements as OverpassElement[])
      : await fetchElements(campus);
    const places = buildPlaces(elements);

    const file: PlaceCatalogFile = {
      id: campus.id,
      name: campus.name,
      source: 'OpenStreetMap (Overpass API)',
      license: 'ODbL-1.0',
      attribution: '© OpenStreetMap contributors',
      generated_at: new Date().toISOString(),
      bbox: campus.bbox,
      places,
    };

    const outPath = path.join(OUT_DIR, `${campus.id}.json`);
    fs.writeFileSync(outPath, JSON.stringify(file) + '\n');

    const byKind = places.reduce<Record<string, number>>((acc, p) => ((acc[p.kind] = (acc[p.kind] ?? 0) + 1), acc), {});
    console.log(
      `${campus.name}: ${elements.length} named OpenStreetMap objects -> ${places.length} places ` +
        `(${Object.entries(byKind).map(([k, n]) => `${n} ${k}`).join(', ')})`
    );
    console.log(`  wrote ${path.relative(process.cwd(), outPath)} (${Math.round(fs.statSync(outPath).size / 1024)} KB)`);
  }
}

main().catch((err) => {
  console.error('places:fetch failed:', err?.message ?? err);
  process.exit(1);
});
