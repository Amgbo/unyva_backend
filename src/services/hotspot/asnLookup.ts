/**
 * Maps an IP address to its Autonomous System Number using a local MMDB file
 * (DB-IP's free ASN Lite database by default; MaxMind GeoLite2-ASN also works
 * because it uses the same fields). No IP address ever leaves the server.
 *
 * The file lives at HOTSPOT_ASN_DB_PATH, or data/dbip-asn-lite.mmdb by default,
 * and is kept current by asnDatabase.ts. Until it exists, lookups report
 * 'asn_db_unavailable' and iPhone users choose their network manually.
 */

import fs from 'node:fs';
import net from 'node:net';
import maxmind, { type AsnResponse, type Reader } from 'maxmind';
import { getAsnDbPath } from './asnDatabase.js';

export type AsnLookupResult =
  | { asn: number; organization: string | null }
  | { asn: null; reason: 'asn_db_unavailable' | 'invalid_ip' | 'private_ip' | 'not_found' | 'lookup_failed' };

const RETRY_AFTER_FAILURE_MS = 10 * 60_000;

let reader: Reader<AsnResponse> | null = null;
let opening: Promise<Reader<AsnResponse> | null> | null = null;
let lastOpenFailureAt = 0;

async function getReader(): Promise<Reader<AsnResponse> | null> {
  if (reader) return reader;
  if (opening) return opening;
  if (Date.now() - lastOpenFailureAt < RETRY_AFTER_FAILURE_MS) return null;

  const dbPath = getAsnDbPath();
  if (!fs.existsSync(dbPath)) return null;

  opening = maxmind
    .open<AsnResponse>(dbPath)
    .then((r) => {
      reader = r;
      return r;
    })
    .catch((err) => {
      lastOpenFailureAt = Date.now();
      console.error('[Hotspot][ASN] Failed to open ASN database:', err?.message ?? err);
      return null;
    })
    .finally(() => {
      opening = null;
    });
  return opening;
}

/** Called after the database file is replaced, so the next lookup reopens it. */
export function reloadAsnReader(): void {
  reader = null;
  lastOpenFailureAt = 0;
}

/** Strips the IPv4-mapped IPv6 prefix and validates the address. */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ip = raw.trim().replace(/^::ffff:/i, '');
  return net.isIP(ip) ? ip : null;
}

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

export async function lookupAsn(rawIp: string | null | undefined): Promise<AsnLookupResult> {
  const ip = normalizeIp(rawIp);
  if (!ip) return { asn: null, reason: 'invalid_ip' };
  if (isPrivateIp(ip)) return { asn: null, reason: 'private_ip' };

  const db = await getReader();
  if (!db) return { asn: null, reason: 'asn_db_unavailable' };

  try {
    const result = db.get(ip);
    if (!result?.autonomous_system_number) return { asn: null, reason: 'not_found' };
    return {
      asn: result.autonomous_system_number,
      organization: result.autonomous_system_organization ?? null,
    };
  } catch (err) {
    console.warn('[Hotspot][ASN] Lookup failed:', (err as Error)?.message ?? err);
    return { asn: null, reason: 'lookup_failed' };
  }
}
