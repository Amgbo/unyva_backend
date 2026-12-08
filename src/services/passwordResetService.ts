/**
 * "Forgot password": a 6-digit code sent by text message (Arkesel) or email.
 *
 *   - the code goes only to the phone number / email already on the account,
 *     never to one typed on the reset screen;
 *   - codes expire after 15 minutes; an account gets 5 wrong tries across
 *     its codes, so guessing one (1 in a million per try) is not practical;
 *   - a late text still works after a resend: the newest 3 codes stay valid;
 *   - only a hash of the code is stored;
 *   - a new code can be requested once a minute per account, and texts are
 *     capped per account per day because each one costs money;
 *   - when sending fails the student is told, instead of waiting for a code
 *     that will never arrive.
 *
 * Table created at start-up (database-init.ts) and by
 * migrations/055_password_reset_codes.sql; keep the two in sync.
 */

import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { pool } from '../db.js';
import { mailer, mailFrom } from '../utils/mailer.js';
import { isSmsConfigured, maskPhone, normalizeGhanaPhone, sendSms } from './smsService.js';

export const RESET_CODE_TTL_MINUTES = 15;
export const RESET_MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_SECONDS = 60;
export const MAX_SMS_CODES_PER_DAY = 5;
/** Codes valid at the same time (a late text still works after a resend). */
export const MAX_ACTIVE_CODES = 3;
export const MIN_PASSWORD_LENGTH = 8;

export type ResetChannel = 'sms' | 'email';

export async function ensurePasswordResetSchema(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_codes (
      id SERIAL PRIMARY KEY,
      student_id VARCHAR(20) NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
      code_hash CHAR(64) NOT NULL,
      channel VARCHAR(10) NOT NULL DEFAULT 'email',
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE password_reset_codes ADD COLUMN IF NOT EXISTS channel VARCHAR(10) NOT NULL DEFAULT 'email';
    CREATE INDEX IF NOT EXISTS idx_password_reset_codes_student ON password_reset_codes (student_id, created_at DESC);
  `);
}

const hashCode = (studentId: string, code: string) =>
  crypto.createHash('sha256').update(`${studentId}:${code}`).digest('hex');

export function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  if (!domain) return 'your email';
  const shown =
    name.length <= 2 ? name[0] ?? '' : `${name[0]}${'•'.repeat(Math.min(6, name.length - 2))}${name[name.length - 1]}`;
  return `${shown}@${domain}`;
}

interface Account {
  student_id: string;
  email: string | null;
  phone: string | null;
  first_name: string | null;
}

async function findAccount(identifier: string): Promise<Account | null> {
  const value = String(identifier || '').trim();
  if (!value) return null;
  const result = await pool.query(
    `SELECT student_id, email, phone, first_name FROM students
      WHERE student_id = $1 OR LOWER(email) = LOWER($1)
      LIMIT 2`,
    [value]
  );
  return result.rows.length === 1 ? result.rows[0] : null;
}

export type ResetRequestResult =
  | { sent: true; channel: ResetChannel; sentTo: string }
  | {
      sent: false;
      reason:
        | 'no_account' // unknown student ID / email
        | 'no_phone' // account has no valid Ghanaian mobile number
        | 'no_email'
        | 'cooldown' // asked again within a minute
        | 'daily_limit' // too many texts today
        | 'channel_unavailable' // SMS / email not configured on the server
        | 'send_failed'; // the provider refused or could not be reached
      sentTo?: string;
    };

function buildEmail(firstName: string | null, code: string) {
  const greeting = firstName ? `Hi ${firstName},` : 'Hi,';
  return {
    subject: `Your Unyva password reset code: ${code}`,
    text:
      `${greeting}\n\nYour code to reset your Unyva password is ${code}.\n` +
      `It expires in ${RESET_CODE_TTL_MINUTES} minutes.\n\n` +
      `If you did not ask to reset your password, ignore this email; your password stays the same.\n\nUnyva`,
    html:
      `<p>${greeting}</p><p>Your code to reset your Unyva password is:</p>` +
      `<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>` +
      `<p>It expires in ${RESET_CODE_TTL_MINUTES} minutes.</p>` +
      `<p>If you did not ask to reset your password, ignore this email; your password stays the same.</p><p>Unyva</p>`,
  };
}

/** Plain ASCII and under 160 characters, so it is a single SMS part. */
export function buildSmsText(code: string): string {
  return `Unyva: your password reset code is ${code}. It expires in ${RESET_CODE_TTL_MINUTES} minutes. Never share it with anyone.`;
}

/** Creates a code and sends it by text or email to the details on the account. */
export async function requestPasswordReset(identifier: string, channel: ResetChannel): Promise<ResetRequestResult> {
  const account = await findAccount(identifier);
  if (!account) return { sent: false, reason: 'no_account' };

  const phone = normalizeGhanaPhone(account.phone);
  if (channel === 'sms' && !phone) return { sent: false, reason: 'no_phone' };
  if (channel === 'email' && !account.email) return { sent: false, reason: 'no_email' };

  const sentTo = channel === 'sms' ? maskPhone(phone!) : maskEmail(account.email!);

  if (channel === 'sms' && !isSmsConfigured()) return { sent: false, reason: 'channel_unavailable' };
  if (channel === 'email' && !mailer) return { sent: false, reason: 'channel_unavailable' };

  const recent = await pool.query(
    `SELECT
        COUNT(*) FILTER (WHERE created_at > NOW() - make_interval(secs => $2::int))::int AS last_minute,
        COUNT(*) FILTER (WHERE channel = 'sms' AND created_at > NOW() - INTERVAL '24 hours')::int AS sms_today
       FROM password_reset_codes
      WHERE student_id = $1`,
    [account.student_id, RESEND_COOLDOWN_SECONDS]
  );
  if (recent.rows[0].last_minute > 0) return { sent: false, reason: 'cooldown', sentTo };
  if (channel === 'sms' && recent.rows[0].sms_today >= MAX_SMS_CODES_PER_DAY) {
    return { sent: false, reason: 'daily_limit', sentTo };
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  // Texts can arrive late, and students then ask for another code. Earlier
  // codes keep working until they expire, so whichever text arrives first
  // can be used; only the newest MAX_ACTIVE_CODES stay valid.
  await pool.query(
    `UPDATE password_reset_codes SET used_at = NOW()
      WHERE id IN (
        SELECT id FROM password_reset_codes
         WHERE student_id = $1 AND used_at IS NULL AND expires_at > NOW()
         ORDER BY created_at DESC
        OFFSET $2
      )`,
    [account.student_id, MAX_ACTIVE_CODES - 1]
  );
  const inserted = await pool.query(
    `INSERT INTO password_reset_codes (student_id, code_hash, channel, expires_at)
     VALUES ($1, $2, $3, NOW() + make_interval(mins => $4::int))
     RETURNING id`,
    [account.student_id, hashCode(account.student_id, code), channel, RESET_CODE_TTL_MINUTES]
  );

  try {
    if (channel === 'sms') {
      const { messageId } = await sendSms(phone!, buildSmsText(code));
      // The Arkesel ID lets a missing text be traced in their dashboard.
      console.log(`[password-reset] Reset text accepted by Arkesel for ${account.student_id}${messageId ? ` (message ${messageId})` : ''}`);
    } else {
      const email = buildEmail(account.first_name, code);
      await mailer!.sendMail({ from: mailFrom, to: account.email!, ...email });
    }
  } catch (err) {
    // The code never reached the student: make sure it cannot be used.
    await pool.query(`UPDATE password_reset_codes SET used_at = NOW() WHERE id = $1`, [inserted.rows[0].id]);
    console.error(`[password-reset] Sending the ${channel} code failed:`, (err as Error)?.message ?? err);
    return { sent: false, reason: 'send_failed', sentTo };
  }

  return { sent: true, channel, sentTo };
}

export type ResetResult = { ok: true } | { ok: false; reason: 'invalid_code' | 'too_many_attempts' | 'weak_password' };

export async function resetPassword(identifier: string, code: string, newPassword: string): Promise<ResetResult> {
  if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > 128) {
    return { ok: false, reason: 'weak_password' };
  }
  const cleanCode = String(code || '').replace(/\D/g, '');
  const account = await findAccount(identifier);
  if (!account || cleanCode.length !== 6) return { ok: false, reason: 'invalid_code' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Every code still valid for this account (a late text may carry an
    // older one). Wrong tries are counted for the account as a whole, on the
    // newest code, so having several codes does not give more guesses.
    const pending = await client.query(
      `SELECT id, code_hash, attempts FROM password_reset_codes
        WHERE student_id = $1 AND used_at IS NULL AND expires_at > NOW()
        ORDER BY created_at DESC
        FOR UPDATE`,
      [account.student_id]
    );
    const rows = pending.rows;
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'invalid_code' };
    }
    const newest = rows[0];
    if (newest.attempts >= RESET_MAX_ATTEMPTS) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'too_many_attempts' };
    }

    const given = Buffer.from(hashCode(account.student_id, cleanCode), 'utf8');
    const matches = rows.some((row: any) => {
      const expected = Buffer.from(String(row.code_hash), 'utf8');
      return expected.length === given.length && crypto.timingSafeEqual(expected, given);
    });
    if (!matches) {
      const attempts = newest.attempts + 1;
      await client.query(`UPDATE password_reset_codes SET attempts = $2::int WHERE id = $1`, [newest.id, attempts]);
      if (attempts >= RESET_MAX_ATTEMPTS) {
        // Out of tries: every code for this account stops working.
        await client.query(
          `UPDATE password_reset_codes SET used_at = NOW() WHERE student_id = $1 AND used_at IS NULL`,
          [account.student_id]
        );
      }
      await client.query('COMMIT');
      return { ok: false, reason: attempts >= RESET_MAX_ATTEMPTS ? 'too_many_attempts' : 'invalid_code' };
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await client.query('UPDATE students SET password = $2 WHERE student_id = $1', [account.student_id, hashed]);
    await client.query(`UPDATE password_reset_codes SET used_at = NOW() WHERE student_id = $1 AND used_at IS NULL`, [
      account.student_id,
    ]);
    await client.query('COMMIT');
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
