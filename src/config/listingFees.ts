// Read lazily: env vars are loaded by dotenv as a side effect of importing db.ts,
// which may happen after this module is first evaluated.

const readInt = (value: string | undefined, fallback: number, min: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
};

export const ADMIN_STUDENT_ID = '22243185';

export const getFreeListingLimit = (): number => readInt(process.env.FREE_LISTING_LIMIT, 3, 0);

export const getFreeListingWindowDays = (): number => readInt(process.env.FREE_LISTING_WINDOW_DAYS, 30, 1);

export const getListingFeePesewas = (): number => readInt(process.env.LISTING_FEE_PESEWAS, 500, 1);

export const getAppDeepLinkScheme = (): string => process.env.APP_DEEP_LINK_SCHEME || 'unyvaapp';

export const getBackendBaseUrl = (): string =>
  process.env.BASE_URL ||
  (process.env.NODE_ENV === 'production' ? 'https://unyva.up.railway.app' : 'http://localhost:5000');

export const isFeeExempt = (studentId: string | null | undefined): boolean =>
  String(studentId ?? '') === ADMIN_STUDENT_ID;
