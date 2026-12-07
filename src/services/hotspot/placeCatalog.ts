/**
 * The places the server can name, kept in memory:
 *   - OpenStreetMap outlines bundled in data/places/*.json (read once), and
 *   - hand-entered circles from hotspot_places (re-read every few minutes),
 *     for places OpenStreetMap is missing.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../../db.js';
import { hotspotConfig } from '../../config/hotspotConfig.js';
import {
  buildPlaceIndex,
  resolvePlace,
  type PlaceIndex,
  type PlaceLookup,
  type PlaceRecord,
  type SourcedPlace,
} from './placeResolver.js';

export const DEFAULT_PLACES_DIR = path.resolve(process.cwd(), 'data', 'places');

export function getPlacesDir(): string {
  return process.env.HOTSPOT_PLACES_DIR?.trim() || DEFAULT_PLACES_DIR;
}

/** Shape of data/places/<campus>.json, written by scripts/fetch-campus-places.ts. */
export interface PlaceCatalogFile {
  id: string;
  name: string;
  source: string;
  license: string;
  attribution: string;
  generated_at: string;
  bbox: [number, number, number, number];
  places: PlaceRecord[];
}

interface Bundled {
  places: SourcedPlace[];
  attributions: string[];
}

let bundled: Bundled | null = null;
let dbPlaces: { places: SourcedPlace[]; loadedAt: number } | null = null;
let index: { value: PlaceIndex; dbLoadedAt: number } | null = null;

export function loadBundledPlaces(dir: string = getPlacesDir()): Bundled {
  const places: SourcedPlace[] = [];
  const attributions = new Set<string>();

  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    console.warn(`[Hotspot][Places] No place catalogue at ${dir}; spots will not have names.`);
  }

  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as PlaceCatalogFile;
      if (!Array.isArray(data.places)) throw new Error('missing places array');
      for (const p of data.places) places.push({ ...p, source: 'openstreetmap' });
      if (data.attribution) attributions.add(data.attribution);
    } catch (err) {
      console.warn(`[Hotspot][Places] Skipping ${file}:`, (err as Error)?.message ?? err);
    }
  }

  return { places, attributions: [...attributions] };
}

function getBundled(): Bundled {
  if (!bundled) bundled = loadBundledPlaces();
  return bundled;
}

async function getDbPlaces(): Promise<{ places: SourcedPlace[]; loadedAt: number }> {
  if (dbPlaces && Date.now() - dbPlaces.loadedAt < hotspotConfig.places.dbRefreshMs) return dbPlaces;
  try {
    const result = await pool.query(
      `SELECT id, name, latitude, longitude, radius_meters
         FROM hotspot_places
        WHERE is_active IS DISTINCT FROM false`
    );
    const places: SourcedPlace[] = result.rows.map((r: any) => {
      const radius = Number(r.radius_meters) || 100;
      return {
        id: `db:${r.id}`,
        name: String(r.name),
        category: 'landmark',
        kind: 'site',
        major: true,
        lat: Number(r.latitude),
        lng: Number(r.longitude),
        area_m2: Math.round(Math.PI * radius * radius),
        rings: null,
        radius_m: radius,
        source: 'unyva',
      };
    });
    dbPlaces = { places, loadedAt: Date.now() };
  } catch (err) {
    console.warn('[Hotspot][Places] Could not load hotspot_places:', (err as Error)?.message ?? err);
    dbPlaces = { places: dbPlaces?.places ?? [], loadedAt: Date.now() };
  }
  return dbPlaces;
}

export async function getPlaceIndex(): Promise<PlaceIndex> {
  const db = await getDbPlaces();
  if (!index || index.dbLoadedAt !== db.loadedAt) {
    index = { value: buildPlaceIndex([...getBundled().places, ...db.places]), dbLoadedAt: db.loadedAt };
  }
  return index.value;
}

export async function lookupPlace(latitude: number, longitude: number): Promise<PlaceLookup> {
  return resolvePlace(await getPlaceIndex(), latitude, longitude);
}

/** Credit lines for the bundled data, e.g. "© OpenStreetMap contributors". */
export function placeAttributions(): string[] {
  return getBundled().attributions;
}

/** For tests: forget everything loaded so far. */
export function resetPlaceCatalog(): void {
  bundled = null;
  dbPlaces = null;
  index = null;
}
