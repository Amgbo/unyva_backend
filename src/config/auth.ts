/**
 * Login token (JWT) settings.
 *
 * There is deliberately no fallback secret: with a known default anyone could
 * sign their own tokens and log in as any student. The server refuses to
 * start without a real JWT_SECRET (see assertAuthConfig in index.ts).
 */

const KNOWN_PLACEHOLDERS = new Set([
  'your-super-secret-jwt-key-change-this-in-production',
  'your_jwt_secret',
  'changeme',
  'secret',
]);

export class AuthConfigError extends Error {}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) throw new AuthConfigError('JWT_SECRET is not set');
  if (KNOWN_PLACEHOLDERS.has(secret)) throw new AuthConfigError('JWT_SECRET is still a placeholder value');
  return secret;
}

/** Called once at start-up so a missing secret stops the server instead of weakening logins. */
export function assertAuthConfig(): void {
  const secret = getJwtSecret();
  if (secret.length < 32) {
    console.warn('⚠️  JWT_SECRET is shorter than 32 characters. Use a long random value (e.g. `openssl rand -hex 32`).');
  }
}

export const JWT_EXPIRES_IN = '7d';
