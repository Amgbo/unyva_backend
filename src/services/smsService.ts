/**
 * Text messages through Arkesel (Ghana), used for password reset codes.
 *
 *   POST {ARKESEL_BASE_URL}/api/v2/sms/send
 *   header  api-key: <ARKESEL_API_KEY>
 *   body    { sender, message, recipients: ["233XXXXXXXXX"] }
 *
 * It is an HTTPS API, so it works on Railway plans that block SMTP.
 *
 * Environment:
 *   ARKESEL_API_KEY    required to send (Arkesel dashboard → API keys)
 *   ARKESEL_SENDER_ID  approved sender ID shown on the phone (default "Unyva", max 11 characters)
 *   ARKESEL_SANDBOX    "true" asks Arkesel not to deliver or charge (for testing)
 *   ARKESEL_BASE_URL   only for tests (default https://sms.arkesel.com)
 */

export class SmsError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null
  ) {
    super(message);
    this.name = 'SmsError';
  }
}

const SEND_TIMEOUT_MS = 10_000;

export function isSmsConfigured(): boolean {
  return Boolean(process.env.ARKESEL_API_KEY?.trim());
}

function senderId(): string {
  // Alphanumeric sender IDs are limited to 11 characters by the networks.
  return (process.env.ARKESEL_SENDER_ID?.trim() || 'Unyva').slice(0, 11);
}

/**
 * A Ghanaian mobile number in the international form Arkesel expects
 * ("233241234567"), or null when it is not one.
 * Accepts 0241234567, 241234567, +233 24 123 4567, 233241234567, 00233...
 */
export function normalizeGhanaPhone(raw: string | null | undefined): string | null {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('00233')) digits = digits.slice(2);
  if (digits.startsWith('233')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  // Mobile numbers: 9 digits after the country code, starting 2 or 5 (020–028, 050–059).
  if (!/^[25]\d{8}$/.test(digits)) return null;
  return `233${digits}`;
}

/** A Ghanaian mobile number in the local 10-digit form ("0241234567"), or null. Used for storage. */
export function toLocalGhanaPhone(raw: string | null | undefined): string | null {
  const international = normalizeGhanaPhone(raw);
  return international ? `0${international.slice(3)}` : null;
}

/** "233241234567" -> "024•••••67", so students recognise the number without exposing it. */
export function maskPhone(international: string): string {
  const local = `0${international.replace(/^233/, '')}`;
  return `${local.slice(0, 3)}${'•'.repeat(Math.max(0, local.length - 5))}${local.slice(-2)}`;
}

function describeFailure(status: number, body: any): string {
  const providerMessage = typeof body?.message === 'string' ? body.message : null;
  switch (status) {
    case 401:
      return 'Arkesel rejected the API key (check ARKESEL_API_KEY)';
    case 403:
      return `Arkesel refused the request; check that sender ID "${senderId()}" is approved${providerMessage ? ` (${providerMessage})` : ''}`;
    case 422:
      return `Arkesel rejected the message${providerMessage ? `: ${providerMessage}` : ''}`;
    default:
      return `Arkesel answered ${status}${providerMessage ? `: ${providerMessage}` : ''}`;
  }
}

/**
 * Sends one text. Throws SmsError if Arkesel does not accept it.
 * Returns Arkesel's message ID (when it gives one) so delivery can be traced
 * in the Arkesel dashboard. Accepted is not the same as delivered: the
 * network can still drop it, e.g. when the sender ID is not approved.
 */
export async function sendSms(to: string, message: string): Promise<{ messageId: string | null }> {
  const apiKey = process.env.ARKESEL_API_KEY?.trim();
  if (!apiKey) throw new SmsError('ARKESEL_API_KEY is not set');

  const recipient = normalizeGhanaPhone(to);
  if (!recipient) throw new SmsError('Not a Ghanaian mobile number');

  const baseUrl = (process.env.ARKESEL_BASE_URL?.trim() || 'https://sms.arkesel.com').replace(/\/+$/, '');
  const body: Record<string, unknown> = { sender: senderId(), message, recipients: [recipient] };
  if (process.env.ARKESEL_SANDBOX === 'true') body.sandbox = true;

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/v2/sms/send`, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (err: any) {
    throw new SmsError(`Could not reach Arkesel: ${err?.name === 'TimeoutError' ? 'timed out' : err?.message ?? err}`);
  }

  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new SmsError(describeFailure(res.status, data), res.status);

  // Arkesel reports some failures (e.g. insufficient balance) in the body.
  const status = typeof data?.status === 'string' ? data.status.toLowerCase() : null;
  if (status && status !== 'success' && status !== 'ok') {
    throw new SmsError(`Arkesel did not send the message: ${data?.message ?? status}`, res.status);
  }

  const first = Array.isArray(data?.data) ? data.data[0] : data?.data;
  const messageId = first?.id ?? first?.message_id ?? data?.id ?? null;
  return { messageId: messageId != null ? String(messageId) : null };
}
