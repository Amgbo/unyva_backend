/**
 * Hotspot configuration.
 *
 * Every threshold the Hotspot feature uses lives here so freshness windows,
 * scoring and validation limits are not scattered through the code.
 */

export type RadioTechnology = 'GSM' | 'CDMA' | 'WCDMA' | 'TDSCDMA' | 'LTE' | 'NR';

export const hotspotConfig = {
  /**
   * Coverage is grouped into a fixed grid of square-degree cells. 0.00045° is
   * about 50 m north–south, and about 50 m east–west at Ghana's latitude.
   */
  grid: {
    cellDegrees: 0.00045,
    approxCellMeters: 50,
  },

  /** "Nearby now" recommendations. */
  nearby: {
    defaultRadiusM: 1500,
    maxRadiusM: 5000,
    maxAgeDays: 7,
    maxResults: 20,
    /** Older readings count for less: weight halves every 72 hours. */
    halfLifeHours: 72,
    /** A spot is only recommended when its overall score is at least this. */
    recommendMinScore: 60,
  },

  /** Coverage map and campus analytics (served from hotspot_coverage_cells). */
  map: {
    maxAgeDays: 90,
    maxCells: 2000,
    maxBboxSpanDegrees: 0.5,
    analyticsWindowDays: 30,
    analyticsRadiusM: 2000,
  },

  /**
   * Freshness windows:
   *   0–10 min fresh · 10–60 min recent · 1–24 h today · 1–7 days older ·
   *   over 7 days historical (map only) · over 90 days ignored entirely.
   */
  freshness: {
    freshMinutes: 10,
    recentMinutes: 60,
    todayHours: 24,
    olderDays: 7,
  },

  validation: {
    maxBatchSize: 25,
    maxAccuracyM: 50,
    maxLocationAgeMs: 60_000,
    maxFutureSkewMs: 2 * 60_000,
    maxPastAgeMs: 72 * 60 * 60_000,
    /** Ghana bounding box; readings outside it are rejected. */
    serviceArea: { minLat: 4.5, maxLat: 11.5, minLng: -3.5, maxLng: 1.5 },
    /** A speed test that moved less data than this is too short to trust. */
    minSpeedTestBytes: 100_000,
  },

  /** Per-user server-side quotas. */
  quotas: {
    measurementsPerHour: 40,
    speedTestsPerHour: 10,
  },

  /**
   * Signal quality is a straight line from 0% at the first value to 100% at
   * the second. The ranges line up with the usual bands, e.g. LTE RSRP:
   * -80 dBm = 80% (excellent), -90 = 60% (good), -100 = 40% (fair).
   */
  signalQualityRange: {
    LTE: [-120, -70],
    NR: [-120, -70],
    WCDMA: [-115, -65],
    TDSCDMA: [-115, -65],
    GSM: [-110, -60],
    CDMA: [-110, -60],
  } as Record<RadioTechnology, readonly [number, number]>,

  /** Values outside these ranges are sensor errors and are rejected. */
  plausibleDbm: {
    LTE: [-140, -43],
    NR: [-140, -43],
    WCDMA: [-120, -24],
    TDSCDMA: [-120, -24],
    GSM: [-113, -51],
    CDMA: [-120, -40],
  } as Record<RadioTechnology, readonly [number, number]>,

  /** Measured performance (speed tests). */
  performance: {
    /** Download speed that earns a full download score. */
    fullScoreDownloadMbps: 25,
    bestLatencyMs: 50,
    worstLatencyMs: 500,
    downloadWeight: 0.7,
    latencyWeight: 0.3,
  },

  confidence: {
    /** Number of reports at which the sample-size factor reaches 100%. */
    targetReports: 10,
    halfLifeHours: 72,
  },

  /** Background job that rebuilds hotspot_coverage_cells and names cells. */
  job: {
    intervalMs: 10 * 60_000,
    initialDelayMs: 20_000,
    labelLookupsPerRun: 25,
    labelRetryAfterHours: 24,
    labelTtlDays: 30,
  },

  /**
   * Place names ("Dr. Hilla Limann Hall", "Near Balme Library"). Outlines come
   * from OpenStreetMap (data/places/*.json, built by `npm run places:fetch`);
   * hand-entered circles from hotspot_places are added on top.
   */
  places: {
    /** Halls, faculties, markets and other landmarks name a spot up to this far away. */
    majorNearM: 120,
    /** Shops, kiosks and restaurants only name a spot when it is this close. */
    minorNearM: 30,
    /** Suburb and neighbourhood names give context ("East Legon") up to this far away. */
    areaNearM: 2500,
    /** Open sites (fields, compounds) larger than this in m² only give context. */
    maxSiteAreaM2: 60_000,
    /** University and school grounds larger than this in m² only give context. */
    maxCampusSiteAreaM2: 20_000,
    /** Hand-entered places are re-read from the database this often. */
    dbRefreshMs: 10 * 60_000,
  },

  /** iPhone carrier detection from the mobile-data IP address. */
  asn: {
    /** Learned mappings need this many Android observations... */
    minObservations: 3,
    /** ...and this share of all observations for that ASN. */
    minShare: 0.9,
  },
} as const;

export type HotspotConfig = typeof hotspotConfig;
