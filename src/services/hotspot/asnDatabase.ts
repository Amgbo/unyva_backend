/**
 * Keeps a local copy of DB-IP's free "IP to ASN Lite" database up to date.
 *
 * DB-IP publishes a new file every month at
 *   https://download.db-ip.com/free/dbip-asn-lite-YYYY-MM.mmdb.gz
 * No account or key is needed. Licence: CC BY 4.0, so the app credits DB-IP
 * (https://db-ip.com) on its About screen.
 *
 * The server downloads the file at start-up when its copy is missing or from
 * an older month, then checks once a day. That suits hosts whose disk is wiped
 * on every deploy (Railway). Set HOTSPOT_ASN_AUTO_UPDATE=false to manage the
 * file yourself (see scripts/update-asn-db.ts).
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import zlib from 'node:zlib';
import maxmind, { type AsnResponse } from 'maxmind';

export const DEFAULT_ASN_DB_PATH = path.resolve(process.cwd(), 'data', 'dbip-asn-lite.mmdb');

const DOWNLOAD_TIMEOUT_MS = 120_000;
const CHECK_INTERVAL_MS = 24 * 60 * 60_000;
const INITIAL_DELAY_MS = 5_000;

export interface AsnDbMeta {
  source: 'db-ip';
  month: string;
  downloadedAt: string;
}

export interface AsnDbUpdateResult {
  updated: boolean;
  month: string | null;
  path: string;
}

export function getAsnDbPath(): string {
  return process.env.HOTSPOT_ASN_DB_PATH?.trim() || DEFAULT_ASN_DB_PATH;
}

export function isAsnAutoUpdateEnabled(): boolean {
  const value = process.env.HOTSPOT_ASN_AUTO_UPDATE;
  if (value === undefined) return true;
  return !['false', '0', 'no', 'off'].includes(value.trim().toLowerCase());
}

/** The month of `date` and the month before it, as "YYYY-MM" (UTC). */
export function dbipMonths(date: Date): [string, string] {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const format = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`;
  return [format(year, month), month === 0 ? format(year - 1, 11) : format(year, month - 1)];
}

export function dbipUrl(month: string): string {
  return `https://download.db-ip.com/free/dbip-asn-lite-${month}.mmdb.gz`;
}

const metaPathFor = (dbPath: string) => `${dbPath}.json`;

export async function readAsnDbMeta(dbPath: string = getAsnDbPath()): Promise<AsnDbMeta | null> {
  try {
    return JSON.parse(await fsp.readFile(metaPathFor(dbPath), 'utf8')) as AsnDbMeta;
  } catch {
    return null;
  }
}

/**
 * Downloads this month's file (or last month's, early in a month before the
 * new one is out) unless the local copy is already that month. The new file
 * replaces the old one only after it opens and answers a test lookup.
 */
export async function updateAsnDatabase(
  options: { force?: boolean; now?: Date } = {}
): Promise<AsnDbUpdateResult> {
  const dbPath = getAsnDbPath();
  const now = options.now ?? new Date();
  const meta = await readAsnDbMeta(dbPath);
  const haveFile = fs.existsSync(dbPath);
  const tempPath = `${dbPath}.download`;
  let lastError: unknown = null;

  await fsp.mkdir(path.dirname(dbPath), { recursive: true });

  for (const month of dbipMonths(now)) {
    if (!options.force && haveFile && meta?.month === month) {
      return { updated: false, month, path: dbPath };
    }
    try {
      await downloadGunzipped(dbipUrl(month), tempPath);
      await assertUsable(tempPath);
      await fsp.rename(tempPath, dbPath);
      const newMeta: AsnDbMeta = { source: 'db-ip', month, downloadedAt: new Date().toISOString() };
      await fsp.writeFile(metaPathFor(dbPath), JSON.stringify(newMeta, null, 2));
      return { updated: true, month, path: dbPath };
    } catch (err) {
      lastError = err;
      await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  throw new Error(`Could not download the DB-IP ASN database: ${(lastError as Error)?.message ?? lastError}`);
}

async function downloadGunzipped(url: string, destination: string): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`${url} answered HTTP ${response.status}`);
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream),
      zlib.createGunzip(),
      fs.createWriteStream(destination)
    );
  } finally {
    clearTimeout(timeout);
  }
}

/** A real database answers a lookup for a well-known address (8.8.8.8, Google). */
async function assertUsable(file: string): Promise<void> {
  const reader = await maxmind.open<AsnResponse>(file);
  const probe = reader.get('8.8.8.8');
  if (!probe?.autonomous_system_number) throw new Error('downloaded file did not answer a test lookup');
}

let initialTimer: NodeJS.Timeout | null = null;
let intervalTimer: NodeJS.Timeout | null = null;

/** Keeps the file current in the background; `onUpdated` lets the reader reload it. */
export function startAsnDatabaseUpdates(onUpdated: () => void): void {
  if (!isAsnAutoUpdateEnabled() || initialTimer || intervalTimer) return;

  const run = async () => {
    try {
      const result = await updateAsnDatabase();
      if (result.updated) {
        onUpdated();
        console.log(`[Hotspot][ASN] Using DB-IP ASN database ${result.month} (${result.path})`);
      }
    } catch (err) {
      console.warn('[Hotspot][ASN]', (err as Error)?.message ?? err, '- iPhone users can still choose their network.');
    }
  };

  initialTimer = setTimeout(() => {
    initialTimer = null;
    void run();
  }, INITIAL_DELAY_MS);
  intervalTimer = setInterval(() => void run(), CHECK_INTERVAL_MS);
  initialTimer.unref();
  intervalTimer.unref();
}

export function stopAsnDatabaseUpdates(): void {
  if (initialTimer) clearTimeout(initialTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  initialTimer = null;
  intervalTimer = null;
}
