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
    const { email, amount } = req.body ?? {}; // amount in pesewas
    // Always bind the transaction to the authenticated user, never the request body.
    const student_id = String(req.user?.id ?? '');
    if (!student_id) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }

    if (!email || !amount) {
      console.warn('❌ Payment init failed: missing email or amount');
      res.status(400).json({ error: 'Email and amount are required' });
      return;
    }

    console.log(`📍 Initializing payment - student: ${student_id}, email: ${email}, amount: ${amount} pesewas`);

    // Initialize payment with Paystack
    const baseUrl = process.env.BASE_URL || (process.env.NODE_ENV === 'production'
      ? 'https://unyva.up.railway.app'
      : 'http://localhost:5000');

    const response = await axios.post('https://api.paystack.co/transaction/initialize', {
      email,
      amount,
      callback_url: `${baseUrl}/payment-success`,
      metadata: {
        student_id,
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
      // Additional safety checks: ensure the transaction amount and metadata match expectations
      const EXPECTED_AMOUNT = Number(process.env.PAYMENT_AMOUNT_PESAWAS || '500'); // default 500 pesewas = GH¢5

      // Normalize amount from Paystack (may be string or number, and sometimes scaled)
      const txnAmount = Number(data.amount);
      if (Number.isNaN(txnAmount)) {
        console.warn(`❌ Unable to parse transaction amount - student: ${student_id}, ref: ${reference}, raw: ${data.amount}`);
        res.status(400).json({ success: false, message: 'Invalid transaction amount', transaction: data });
        return;
      }

      // Accept either exact match in pesewas, or match when scaled (defensive)
      const amountMatches = txnAmount === EXPECTED_AMOUNT || txnAmount === EXPECTED_AMOUNT * 100;
      if (!amountMatches) {
        console.warn(`❌ Amount mismatch - student: ${student_id}, ref: ${reference}, expected: ${EXPECTED_AMOUNT} (or ${EXPECTED_AMOUNT * 100}), got: ${txnAmount}`);
        res.status(400).json({ success: false, message: 'Payment amount does not match expected value', transaction: data });
        return;
      }

      // Ensure metadata.student_id (if provided by Paystack) matches the supplied student_id
      const metadataStudentId = data.metadata?.student_id ?? data.metadata?.studentId ?? null;
      if (metadataStudentId && String(metadataStudentId) !== String(student_id)) {
        console.warn(`❌ Metadata mismatch - student: ${student_id}, ref: ${reference}, metadata student_id: ${metadataStudentId}`);
        res.status(400).json({ success: false, message: 'Payment metadata student_id mismatch', transaction: data });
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
              transaction: data,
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
          transaction: data,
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
        transaction: data,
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

    // Ensure webhook secret is configured
    if (!PAYSTACK_WEBHOOK_SECRET) {
      console.error('PAYSTACK_WEBHOOK_SECRET is not configured. Rejecting webhook.');
      res.status(500).json({ error: 'Webhook secret not configured' });
      return;
    }

    // Verify webhook signature
    const signature = (req.headers['x-paystack-signature'] || req.headers['x-paystack_signature']) as string | undefined;
    if (!signature) {
      console.warn('Missing Paystack signature header');
      res.sendStatus(401);
      return;
    }

    const hash = crypto.createHmac('sha512', PAYSTACK_WEBHOOK_SECRET)
      .update(rawBody)
      .digest('hex');

    const hashBuf = Buffer.from(hash, 'utf8');
    const sigBuf = Buffer.from(String(signature), 'utf8');
    if (hashBuf.length !== sigBuf.length || !crypto.timingSafeEqual(hashBuf, sigBuf)) {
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
