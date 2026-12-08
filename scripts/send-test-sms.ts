/**
 * Sends one test text through Arkesel, to check the API key and sender ID
 * before relying on password reset texts.
 *
 *   npm run sms:test -- 0241234567
 *
 * Reads ARKESEL_API_KEY / ARKESEL_SENDER_ID (and ARKESEL_SANDBOX) from .env.
 */

import 'dotenv/config';
import { isSmsConfigured, maskPhone, normalizeGhanaPhone, sendSms, SmsError } from '../src/services/smsService.js';

async function main(): Promise<void> {
  const to = process.argv[2];
  const number = normalizeGhanaPhone(to);
  if (!number) {
    console.error('Usage: npm run sms:test -- 0241234567   (a Ghanaian mobile number)');
    process.exitCode = 1;
    return;
  }
  if (!isSmsConfigured()) {
    console.error('ARKESEL_API_KEY is not set in unyva_backend/.env');
    process.exitCode = 1;
    return;
  }

  const sender = (process.env.ARKESEL_SENDER_ID?.trim() || 'Unyva').slice(0, 11);
  const sandbox = process.env.ARKESEL_SANDBOX === 'true';
  console.log(`Sending a test text from "${sender}" to ${maskPhone(number)}${sandbox ? ' (sandbox: Arkesel should not deliver it)' : ''}...`);

  try {
    const { messageId } = await sendSms(number, 'Unyva: this is a test message. Password reset texts are set up correctly.');
    console.log(`Arkesel accepted the message${messageId ? ` (message ID ${messageId})` : ''}.`);
    console.log('Accepted is not delivered: if it does not arrive, look up the message in the Arkesel dashboard');
    console.log('(SMS history / reports) and check that the sender ID is approved for the recipient\'s network.');
  } catch (err) {
    const status = err instanceof SmsError && err.status ? ` [HTTP ${err.status}]` : '';
    console.error(`Not sent${status}: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}

void main();
