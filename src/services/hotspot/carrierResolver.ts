/**
 * Works out which carrier a reading belongs to. The backend is the authority:
 *   - Android sends the MCC/MNC of the network it is registered on
 *   - iPhones get the carrier from their mobile-data IP address (ASN), or the
 *     user picks it; either way the carrier id must exist and be active
 * Nothing here ever falls back to a default carrier.
 */

import { pool } from '../../db.js';
import { hotspotConfig } from '../../config/hotspotConfig.js';

export interface CarrierRecord {
  id: number;
  name: string;
  country_code: string;
  network_code: string | null;
  mcc_mnc: string[];
  display_color: string;
  is_active: boolean;
}

const CACHE_TTL_MS = 5 * 60_000;
let cache: { rows: CarrierRecord[]; loadedAt: number } | null = null;

export async function getAllCarriers(): Promise<CarrierRecord[]> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache.rows;
  const result = await pool.query(
    `SELECT id, name, country_code, network_code, mcc_mnc, display_color, is_active
       FROM hotspot_carriers
      ORDER BY name`
  );
  const rows: CarrierRecord[] = result.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    country_code: r.country_code,
    network_code: r.network_code ?? null,
    mcc_mnc: Array.isArray(r.mcc_mnc) ? r.mcc_mnc : [],
    display_color: r.display_color,
    is_active: Boolean(r.is_active),
  }));
  cache = { rows, loadedAt: Date.now() };
  return rows;
}

export async function getActiveCarriers(): Promise<CarrierRecord[]> {
  return (await getAllCarriers()).filter((c) => c.is_active);
}

export async function findActiveCarrierById(id: number): Promise<CarrierRecord | null> {
  return (await getActiveCarriers()).find((c) => c.id === id) ?? null;
}

export async function findCarrierByMccMnc(code: string): Promise<CarrierRecord | null> {
  return (await getActiveCarriers()).find((c) => c.mcc_mnc.includes(code)) ?? null;
}

export function invalidateCarrierCache(): void {
  cache = null;
}

/**
 * Carrier for an ASN. A 'manual' mapping always wins. A 'learned' mapping is
 * used only once enough Android readings agree on it.
 */
export async function findCarrierByAsn(
  asn: number
): Promise<{ carrier: CarrierRecord; source: 'manual' | 'learned' } | null> {
  const result = await pool.query(
    'SELECT carrier_id, source, observations FROM hotspot_carrier_asns WHERE asn = $1',
    [asn]
  );
  const rows = result.rows as Array<{ carrier_id: number; source: 'manual' | 'learned'; observations: number }>;
  if (rows.length === 0) return null;

  const manual = rows.find((r) => r.source === 'manual');
  if (manual) {
    const carrier = await findActiveCarrierById(Number(manual.carrier_id));
    return carrier ? { carrier, source: 'manual' } : null;
  }

  const total = rows.reduce((sum, r) => sum + Number(r.observations), 0);
  const best = rows.reduce((top, r) => (Number(r.observations) > Number(top.observations) ? r : top));
  const { minObservations, minShare } = hotspotConfig.asn;
  if (Number(best.observations) < minObservations || total === 0 || Number(best.observations) / total < minShare) {
    return null;
  }
  const carrier = await findActiveCarrierById(Number(best.carrier_id));
  return carrier ? { carrier, source: 'learned' } : null;
}

/** Counts an Android reading (carrier known from its SIM) seen from this ASN. */
export async function recordAsnObservation(asn: number, carrierId: number): Promise<void> {
  await pool.query(
    `INSERT INTO hotspot_carrier_asns (asn, carrier_id, source, observations, last_seen_at)
     VALUES ($1, $2, 'learned', 1, NOW())
     ON CONFLICT (asn, carrier_id)
     DO UPDATE SET observations = hotspot_carrier_asns.observations + 1, last_seen_at = NOW()`,
    [asn, carrierId]
  );
}
