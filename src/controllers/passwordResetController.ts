import { Request, Response } from 'express';
import {
  MAX_SMS_CODES_PER_DAY,
  MIN_PASSWORD_LENGTH,
  RESET_CODE_TTL_MINUTES,
  requestPasswordReset,
  resetPassword,
  type ResetChannel,
} from '../services/passwordResetService.js';
import { isSmsConfigured } from '../services/smsService.js';
import { mailer } from '../utils/mailer.js';

/** GET /api/students/forgot-password/options: which ways of sending a code the server supports. */
export const getResetOptions = (_req: Request, res: Response): void => {
  res.json({ sms: isSmsConfigured(), email: Boolean(mailer) });
};

/**
 * POST /api/students/forgot-password { identifier, channel: 'sms' | 'email' }
 * identifier is a student ID or email. The code goes to the phone number or
 * email already on that account.
 */
export const forgotPassword = async (req: Request, res: Response): Promise<void> => {
  const identifier = String(req.body?.identifier ?? req.body?.student_id ?? req.body?.email ?? '').trim();
  // Older app versions do not send a channel; they only knew email.
  const channel: ResetChannel = req.body?.channel === 'sms' ? 'sms' : 'email';
  if (!identifier) {
    res.status(400).json({ error: 'Enter your student ID or email' });
    return;
  }

  try {
    const result = await requestPasswordReset(identifier, channel);
    const how = channel === 'sms' ? 'text' : 'email';

    if (result.sent) {
      res.json({
        success: true,
        channel,
        sent_to: result.sentTo,
        message: `We've sent a 6-digit code by ${how} to ${result.sentTo}. It expires in ${RESET_CODE_TTL_MINUTES} minutes.`,
      });
      return;
    }

    switch (result.reason) {
      case 'no_account':
        // Unknown IDs get the generic answer, so they can't be confirmed one by one.
        res.json({
          success: true,
          channel,
          sent_to: null,
          message: `If an account matches, we've sent it a 6-digit code. It expires in ${RESET_CODE_TTL_MINUTES} minutes.`,
        });
        return;
      case 'no_phone':
        res.status(409).json({
          code: 'no_phone',
          error: 'There is no valid phone number on this account. Use email instead, or add your number in your profile once you can log in.',
        });
        return;
      case 'no_email':
        res.status(409).json({ code: 'no_email', error: 'There is no email on this account. Use a text message instead.' });
        return;
      case 'cooldown':
        res.status(429).json({ code: 'cooldown', error: 'A code was just sent. Wait a minute before asking for another one.' });
        return;
      case 'daily_limit':
        res.status(429).json({
          code: 'daily_limit',
          error: `You've asked for ${MAX_SMS_CODES_PER_DAY} text codes today. Use email instead, or try again tomorrow.`,
        });
        return;
      case 'channel_unavailable':
        res.status(503).json({
          code: 'channel_unavailable',
          error: channel === 'sms' ? 'Text codes are not available right now. Use email instead.' : 'Email codes are not available right now. Use a text message instead.',
        });
        return;
      case 'send_failed':
        res.status(502).json({
          code: 'send_failed',
          error: `We couldn't send the ${how} just now. Please try again, or use ${channel === 'sms' ? 'email' : 'a text message'} instead.`,
        });
        return;
    }
  } catch (err: any) {
    console.error('[password-reset] Could not create a reset code:', err?.message ?? err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

/** POST /api/students/reset-password { identifier, code, new_password } */
export const resetPasswordWithCode = async (req: Request, res: Response): Promise<void> => {
  const identifier = String(req.body?.identifier ?? '').trim();
  const code = String(req.body?.code ?? '');
  const newPassword = req.body?.new_password;

  if (!identifier || !code || typeof newPassword !== 'string') {
    res.status(400).json({ error: 'Student ID or email, code and new password are required' });
    return;
  }

  try {
    const result = await resetPassword(identifier, code, newPassword);
    if (result.ok) {
      res.json({ success: true, message: 'Your password has been changed. You can now log in.' });
      return;
    }
    const messages = {
      weak_password: `Use at least ${MIN_PASSWORD_LENGTH} characters for your new password.`,
      invalid_code: 'That code is wrong or has expired. Check the message or request a new code.',
      too_many_attempts: 'Too many wrong codes. Request a new code and try again.',
    } as const;
    res.status(400).json({ error: messages[result.reason], code: result.reason });
  } catch (err: any) {
    console.error('[password-reset] Reset failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not reset your password. Please try again.' });
  }
};
