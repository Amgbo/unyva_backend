import { Request, Response } from 'express';
import axios from 'axios';
import type { PoolClient } from 'pg';
import { pool } from '../db.js';
import crypto from 'crypto';
import { AuthRequest } from '../middleware/authMiddleware.js';
import { fulfillListingPayment, isListingFeeReference } from '../services/listingFeeService.js';

// Paystack keys from environment variables
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
const PAYSTACK_PUBLIC_KEY = process.env.PAYSTACK_PUBLIC_KEY;
const PAYSTACK_WEBHOOK_SECRET = process.env.PAYSTACK_WEBHOOK_SECRET;

const SUBSCRIPTION_DAYS = 30;

/** The monthly subscription price in pesewas (default GH₵5). The server decides it, never the app. */
const subscriptionAmountPesewas = (): number => {
  const configured = Number(process.env.PAYMENT_AMOUNT_PESAWAS || '500');
  return Number.isFinite(configured) && configured > 0 ? Math.round(configured) : 500;
};

/** The parts of a Paystack transaction the app may see (no card or customer details). */
export const publicTransaction = (data: any) => ({
  reference: data?.reference ?? null,
  status: data?.status ?? null,
  amount: data?.amount ?? null,
  currency: data?.currency ?? null,
  paid_at: data?.paid_at ?? data?.paidAt ?? null,
});

/**
 * Whether a Paystack transaction paid the full subscription price in cedis.
 * Also accepts the price x100, which older code treated as a possible
 * scaling mix-up (paying more is never a problem).
 */
const paidFullSubscription = (amount: unknown, currency: unknown): boolean => {
  const expected = subscriptionAmountPesewas();
  const paid = Number(amount);
  const cur = currency == null || currency === '' ? 'GHS' : String(currency).toUpperCase();
  return cur === 'GHS' && Number.isFinite(paid) && (paid === expected || paid === expected * 100);
};

const daysSince = (date: Date | string): number =>
  Math.floor((Date.now() - new Date(date).getTime()) / (1000 * 60 * 60 * 24));

const isSubscriptionActive = (hasPaid: boolean, paymentDate: Date | string | null): boolean =>
  Boolean(hasPaid) && (!paymentDate || daysSince(paymentDate) <= SUBSCRIPTION_DAYS);

type SubscriptionPaymentOutcome =
  | { outcome: 'activated'; student: any }
  | { outcome: 'already_counted'; student: any }
  | { outcome: 'not_found' };

/**
 * Records a successful subscription payment, including renewals after expiry.
 *
 * A payment only counts if Paystack says it happened after the payment already
 * on record. That makes repeated verify/webhook calls for the same payment
 * harmless, and stops an old reference from being replayed to renew for free.
 */
const applySubscriptionPayment = async (
  client: PoolClient,
  lookup: { column: 'student_id' | 'email'; value: string },
  paidAt: string | null
): Promise<SubscriptionPaymentOutcome> => {
  const current = await client.query(
    `SELECT student_id, has_paid, payment_date FROM students WHERE ${lookup.column} = $1 FOR UPDATE`,
    [lookup.value]
  );
  if (current.rows.length === 0) {
    return { outcome: 'not_found' };
  }

  const updated = await client.query(
    `UPDATE students
        SET has_paid = true, payment_date = COALESCE($2::timestamptz, NOW())
      WHERE student_id = $1
        AND (
          has_paid = false
          OR payment_date IS NULL
          OR ($2::timestamptz IS NOT NULL AND payment_date < $2::timestamptz)
        )
      RETURNING *`,
    [current.rows[0].student_id, paidAt]
  );

  return updated.rows[0]
    ? { outcome: 'activated', student: updated.rows[0] }
    : { outcome: 'already_counted', student: current.rows[0] };
};

export const initializePayment = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { email } = req.body ?? {};
    // Always bind the transaction to the authenticated user, never the request body.
    const student_id = String(req.user?.id ?? '');
    if (!student_id) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }

    if (!email) {
      console.warn('❌ Payment init failed: missing email');
      res.status(400).json({ error: 'Email is required' });
      return;
    }

    // The price comes from the server; an amount sent by the app is ignored.
    const amount = subscriptionAmountPesewas();
    console.log(`📍 Initializing subscription payment - student: ${student_id}, amount: ${amount} pesewas`);

    // Initialize payment with Paystack
    const baseUrl = process.env.BASE_URL || (process.env.NODE_ENV === 'production'
      ? 'https://unyva.up.railway.app'
      : 'http://localhost:5000');

    const response = await axios.post('https://api.paystack.co/transaction/initialize', {
      email,
      amount,
      currency: 'GHS',
      callback_url: `${baseUrl}/payment-success`,
      metadata: {
        student_id,
        purpose: 'subscription',
      },
    }, {
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
    });

    const { data } = response.data;

    console.log(`✅ Payment init success - ref: ${data.reference}, student: ${student_id}`);

    res.json({
      authorization_url: data.authorization_url,
      access_code: data.access_code,
      reference: data.reference,
    });
  } catch (error) {
    console.error(`❌ Payment initialization error for student ${req.user?.id}:`, error);
    res.status(500).json({ error: 'Failed to initialize payment' });
  }
};

export const verifyPayment = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { reference, student_id: bodyStudentId } = req.body ?? {};
    // Identity comes from the verified token, not the request body.
    const student_id = String(req.user?.id ?? '');

    if (!student_id) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }

    if (bodyStudentId != null && String(bodyStudentId) !== student_id) {
      console.warn(`❌ Verify payment rejected: token user ${student_id} tried to verify for ${bodyStudentId}`);
      res.status(403).json({ error: 'Cannot verify payment for another student' });
      return;
    }

    if (!reference || typeof reference !== 'string') {
      console.warn(`❌ Verify payment failed: missing reference for student ${student_id}`);
      res.status(400).json({ error: 'Payment reference is required' });
      return;
    }

    console.log(`📍 Verifying payment - student: ${student_id}, reference: ${reference}`);

    // Special handling for admin (student_id: 22243185) - always consider as paid
    if (student_id === '22243185') {
      console.log(`✅ Admin account detected (${student_id}) - payment not required`);
      res.json({
        success: true,
        message: 'Admin account - payment not required',
        student_id,
        is_admin: true,
      });
      return;
    }

    if (await isListingFeeReference(reference)) {
      console.warn(`❌ Verify payment rejected: ${reference} is a listing fee, not a subscription`);
      res.status(400).json({ success: false, message: 'This payment is not a subscription payment' });
      return;
    }

    // Verify payment with Paystack
    const response = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
    });

    const { data } = response.data;

    // A listing fee has the same amount as the subscription; never let one unlock the other.
    if (data?.metadata?.purpose === 'listing_fee') {
      console.warn(`❌ Verify payment rejected: ${reference} is a listing fee, not a subscription`);
      res.status(400).json({ success: false, message: 'This payment is not a subscription payment' });
      return;
    }

    if (data.status === 'success') {
      // The transaction must have paid the full subscription price in cedis.
      if (!paidFullSubscription(data.amount, data.currency)) {
        console.warn(
          `❌ Amount mismatch - student: ${student_id}, ref: ${reference}, expected: ${subscriptionAmountPesewas()} GHS, got: ${data.amount} ${data.currency}`
        );
        res.status(400).json({ success: false, message: 'Payment amount does not match the subscription price' });
        return;
      }

      // Ensure metadata.student_id (if provided by Paystack) matches the supplied student_id
      const metadataStudentId = data.metadata?.student_id ?? data.metadata?.studentId ?? null;
      if (metadataStudentId && String(metadataStudentId) !== String(student_id)) {
        console.warn(`❌ Metadata mismatch - student: ${student_id}, ref: ${reference}, metadata student_id: ${metadataStudentId}`);
        res.status(400).json({ success: false, message: 'Payment metadata student_id mismatch', transaction: publicTransaction(data) });
        return;
      }

      // Use transaction to prevent race conditions
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const applied = await applySubscriptionPayment(
          client,
          { column: 'student_id', value: String(student_id) },
          data.paid_at || data.paidAt || null
        );
        await client.query('COMMIT');

        if (applied.outcome === 'not_found') {
          console.error(`❌ Student not found - student: ${student_id}, ref: ${reference}`);
          res.status(404).json({ error: 'Student not found' });
          return;
        }

        if (applied.outcome === 'already_counted') {
          if (isSubscriptionActive(applied.student.has_paid, applied.student.payment_date)) {
            console.log(`⚠️  Payment already verified - student: ${student_id}, ref: ${reference}`);
            res.json({
              success: true,
              message: 'Payment already verified',
              student_id,
              transaction: publicTransaction(data),
            });
          } else {
            // An older payment that was already used for a past month.
            console.warn(`❌ Old payment reused for renewal - student: ${student_id}, ref: ${reference}`);
            res.status(400).json({
              success: false,
              message: 'This payment was already used for an earlier month. Please make a new payment to renew.',
            });
          }
          return;
        }

        console.log(`✅ Payment verified and updated - student: ${student_id}, ref: ${reference}, amount: ${data.amount} pesewas`);

        res.json({
          success: true,
          message: 'Payment verified and student updated',
          student: applied.student,
          transaction: publicTransaction(data),
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } else {
      res.status(400).json({
        success: false,
        message: 'Payment verification failed',
        transaction: publicTransaction(data),
      });
    }
  } catch (error) {
    console.error(`❌ Payment verification error - student: ${req.user?.id}, ref: ${req.body?.reference}:`, error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getPaymentStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { studentId } = req.params;

    if (String(studentId) !== String(req.user?.id ?? '')) {
      res.status(403).json({ error: 'Cannot view payment status for another student' });
      return;
    }

    console.log(`📍 Checking payment status - student: ${studentId}`);

    // Special handling for admin - always consider as paid
    if (studentId === '22243185') {
      console.log(`✅ Admin account detected (${studentId}) - payment not required`);
      res.json({
        has_paid: true,
        payment_date: null,
        is_admin: true,
      });
      return;
    }

    const query = `
      SELECT has_paid, payment_date
      FROM students
      WHERE student_id = $1;
    `;

    const result = await pool.query(query, [studentId]);

    if (result.rows.length === 0) {
      console.warn(`❌ Student not found - student: ${studentId}`);
      res.status(404).json({ error: 'Student not found' });
      return;
    }

    const { has_paid, payment_date } = result.rows[0];

    const isPaymentValid = isSubscriptionActive(has_paid, payment_date);
    if (has_paid && !isPaymentValid) {
      console.log(`⚠️  Payment expired - student: ${studentId}, paid on: ${payment_date}, ${daysSince(payment_date)} days ago`);
    }

    const daysRemaining = has_paid && payment_date ? Math.max(0, SUBSCRIPTION_DAYS - daysSince(payment_date)) : 0;
    console.log(`✅ Payment status - student: ${studentId}, paid: ${isPaymentValid}, days_remaining: ${daysRemaining}`);

    res.json({
      has_paid: isPaymentValid,
      payment_date: payment_date,
      days_remaining: daysRemaining,
    });
  } catch (error) {
    console.error(`❌ Get payment status error - student: ${req.params.studentId}:`, error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const handleWebhook = async (req: Request, res: Response): Promise<void> => {
  try {
    // Safely obtain raw body for signature verification. The webhook route is
    // mounted with express.raw so req.body should be a Buffer, but guard
    // against other cases to avoid crashes.
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body.toString()
      : typeof req.body === 'string'
      ? req.body
      : JSON.stringify(req.body || {});

    let event: any;
    try {
      event = JSON.parse(rawBody);
    } catch (err) {
      console.error('❌ Failed to parse webhook JSON:', err);
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }

    // Paystack signs webhooks with the account's secret key (it has no separate
    // webhook secret). PAYSTACK_WEBHOOK_SECRET is still accepted in case it was
    // set to that same key.
    const signingKeys = [PAYSTACK_SECRET_KEY, PAYSTACK_WEBHOOK_SECRET].filter((key): key is string => Boolean(key));
    if (signingKeys.length === 0) {
      console.error('PAYSTACK_SECRET_KEY is not configured. Rejecting webhook.');
      res.status(500).json({ error: 'Payment configuration not available' });
      return;
    }

    const signature = (req.headers['x-paystack-signature'] || req.headers['x-paystack_signature']) as string | undefined;
    if (!signature) {
      console.warn('Missing Paystack signature header');
      res.sendStatus(401);
      return;
    }

    const sigBuf = Buffer.from(String(signature), 'utf8');
    const signedByPaystack = signingKeys.some((key) => {
      const hashBuf = Buffer.from(crypto.createHmac('sha512', key).update(rawBody).digest('hex'), 'utf8');
      return hashBuf.length === sigBuf.length && crypto.timingSafeEqual(hashBuf, sigBuf);
    });
    if (!signedByPaystack) {
      console.warn('Invalid Paystack webhook signature');
      res.sendStatus(401);
      return;
    }

    // Listing fees share the GH₵5 amount with the subscription, so they must be
    // routed away before the subscription logic below marks has_paid.
    if (event.event === 'charge.success' && await isListingFeeReference(event.data?.reference, event.data?.metadata)) {
      const outcome = await fulfillListingPayment(String(event.data?.reference ?? ''), event.data);
      console.log(`Listing fee webhook - ref: ${event.data?.reference}, outcome: ${outcome}`);
      res.status(200).json({ status: 'success' });
      return;
    }

    // Handle charge.success event
    if (event.event === 'charge.success') {
      // The payment is started in the app/web page, so its amount cannot be
      // trusted: only a full-price payment in cedis counts as a subscription.
      if (!paidFullSubscription(event.data?.amount, event.data?.currency)) {
        console.warn(
          `Webhook ignored: ref ${event.data?.reference} paid ${event.data?.amount} ${event.data?.currency}, not the subscription price`
        );
        res.status(200).json({ status: 'ignored', message: 'Amount does not match the subscription price' });
        return;
      }

      const email = event.data?.customer?.email || null;
      const rawStudentId = event.data?.metadata?.student_id ?? event.data?.metadata?.studentId ?? null;
      const studentId = rawStudentId ? String(rawStudentId) : null;

      // Skip webhook processing for admin
      if (studentId === '22243185') {
        console.log('Admin account detected in webhook - skipping payment update');
        res.status(200).json({ status: 'success', message: 'Admin account - no payment update needed' });
        return;
      }

      const lookup = studentId
        ? { column: 'student_id' as const, value: String(studentId) }
        : { column: 'email' as const, value: String(email) };

      // Use transaction to prevent race conditions
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const applied = await applySubscriptionPayment(client, lookup, event.data?.paid_at || null);
        await client.query('COMMIT');

        if (applied.outcome === 'not_found') {
          console.log(`Student not found for ${lookup.column} ${lookup.value}`);
          res.status(200).json({ status: 'success', message: 'Student not found' });
          return;
        }

        if (applied.outcome === 'already_counted') {
          console.log(`Payment already confirmed for ${lookup.column} ${lookup.value}`);
          res.status(200).json({ status: 'success', message: 'Payment already confirmed' });
          return;
        }

        console.log(`Payment confirmed via webhook for ${lookup.column} ${lookup.value}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    res.status(200).json({ status: 'success' });
  } catch (error) {
    console.error('Webhook handling error:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
};
