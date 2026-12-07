/**
 * Signal quality is computed only here, on the backend, from the raw value the
 * phone reported for its radio technology. Phones never send a quality %.
 */

import { hotspotConfig, type RadioTechnology } from '../../config/hotspotConfig.js';

export type { RadioTechnology };
export type NetworkGeneration = '2G' | '3G' | '4G' | '5G';
export type QualityBand = 'excellent' | 'good' | 'fair' | 'poor';

export const RADIO_TECHNOLOGIES: readonly RadioTechnology[] = ['GSM', 'CDMA', 'WCDMA', 'TDSCDMA', 'LTE', 'NR'];
export const NETWORK_GENERATIONS: readonly NetworkGeneration[] = ['2G', '3G', '4G', '5G'];

export function isRadioTechnology(value: unknown): value is RadioTechnology {
  return typeof value === 'string' && (RADIO_TECHNOLOGIES as readonly string[]).includes(value);
}

export function isNetworkGeneration(value: unknown): value is NetworkGeneration {
  return typeof value === 'string' && (NETWORK_GENERATIONS as readonly string[]).includes(value);
}

export function generationForTechnology(technology: RadioTechnology): NetworkGeneration {
  switch (technology) {
    case 'NR':
      return '5G';
    case 'LTE':
      return '4G';
    case 'WCDMA':
    case 'TDSCDMA':
      return '3G';
    case 'GSM':
    case 'CDMA':
      return '2G';
  }
}

export function isPlausibleDbm(technology: RadioTechnology, dbm: number): boolean {
  const [min, max] = hotspotConfig.plausibleDbm[technology];
  return Number.isFinite(dbm) && dbm >= min && dbm <= max;
}

/**
 * Quality 0–100 from the raw reading. Falls back to the Android signal level
 * (0–4 bars) when no dBm value is available. Returns null when neither exists
 * (iPhones, or a speed-test-only reading).
 */
export function computeSignalQuality(
  technology: RadioTechnology | null,
  dbm: number | null,
  level: number | null
): number | null {
  if (technology && dbm != null && Number.isFinite(dbm)) {
    const [zeroAt, fullAt] = hotspotConfig.signalQualityRange[technology];
    const ratio = (dbm - zeroAt) / (fullAt - zeroAt);
    return Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  }

  if (level != null && Number.isInteger(level) && level >= 0 && level <= 4) {
    return level * 25;
  }

  return null;
}

export function qualityBand(quality: number): QualityBand {
  if (quality >= 80) return 'excellent';
  if (quality >= 60) return 'good';
  if (quality >= 40) return 'fair';
  return 'poor';
}
