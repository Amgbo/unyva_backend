import axios from 'axios';
import crypto from 'crypto';
import type { PoolClient } from 'pg';
import { pool } from '../db.js';
import {
  getAppDeepLinkScheme,
  getBackendBaseUrl,
  getFreeListingLimit,
  getFreeListingWindowDays,
  getListingFeePesewas,
  isFeeExempt,
} from '../config/listingFees.js';
import { notificationService } from './notificationService.js';

export type ListingType = 'product' | 'service';

export const isListingType = (value: unknown): value is ListingType =>
  value === 'product' || value === 'service';

const LISTING_TABLE: Record<ListingType, 'products' | 'services'> = {
  product: 'products',
  service: 'services',
};

type Queryable = Pick<PoolClient, 'query'>;

export class ListingFeeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ListingFeeError';
  }
}

export interface ListingQuota {
  free_limit: number;
  free_used: number;
  free_remaining: number;
  window_days: number;
  next_free_at: string | null;
  fee_pesewas: number;
  exempt: boolean;
}

export interface ListingPaymentRow {
  id: number;
  reference: string;
  student_id: string | null;
  listing_type: ListingType;
  listing_id: number;
  listing_title: string | null;
  amount_pesewas: number;
  currency: string;
  status: 'pending' | 'success' | 'failed';
  authorization_url: string | null;
  channel: string | null;
  paystack_transaction_id: string | null;
  paid_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// Free quota (rolling window)
// ---------------------------------------------------------------------------

export const getQuota = async (studentId: string, db: Queryable = pool): Promise<ListingQuota> => {
  const limit = getFreeListingLimit();
  const windowDays = getFreeListingWindowDays();
  const feePesewas = getListingFeePesewas();

  if (isFeeExempt(studentId)) {
    return {
      free_limit: limit,
      free_used: 0,
      free_remaining: limit,
      window_days: windowDays,
      next_free_at: null,
      fee_pesewas: feePesewas,
      exempt: true,
    };
  }

  const result = await db.query(
    `SELECT claimed_at + make_interval(days => $2) AS frees_at
       FROM free_listing_claims
      WHERE student_id = $1 AND claimed_at > NOW() - make_interval(days => $2)
      ORDER BY claimed_at ASC`,
    [studentId, windowDays]
  );

  const used = result.rows.length;
  const remaining = Math.max(0, limit - used);
  // When the quota is full, a slot frees up as soon as enough of the oldest
  // claims age out of the window.
  const freesAt = remaining === 0 && limit > 0 ? result.rows[used - limit]?.frees_at : null;

  return {
    free_limit: limit,
    free_used: used,
    free_remaining: remaining,
    window_days: windowDays,
    next_free_at: freesAt ? new Date(freesAt).toISOString() : null,
    fee_pesewas: feePesewas,
    exempt: false,
  };
};

/**
 * Must run inside a transaction. Serialises quota decisions per seller so two
 * simultaneous posts can't both take the last free slot.
 */
export const hasFreeSlot = async (client: PoolClient, studentId: string): Promise<boolean> => {
  if (isFeeExempt(studentId)) return true;
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`listing_quota:${studentId}`]);
  const quota = await getQuota(studentId, client);
  return quota.free_remaining > 0;
};

export const recordFreeClaim = async (
  client: PoolClient,
  studentId: string,
  listingType: ListingType,
  listingId: number
): Promise<void> => {
  if (isFeeExempt(studentId)) return;
  await client.query(
    `INSERT INTO free_listing_claims (student_id, listing_type, listing_id) VALUES ($1, $2, $3)`,
    [studentId, listingType, listingId]
  );
};

// ---------------------------------------------------------------------------
// Paystack
// ---------------------------------------------------------------------------

const paystackHeaders = () => {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) {
    throw new ListingFeeError(500, 'Payment configuration not available');
  }
  return { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' };
};

/** Returns Paystack's transaction data, or null when Paystack doesn't know the reference. */
export const verifyWithPaystack = async (reference: string): Promise<any | null> => {
  try {
    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      { headers: paystackHeaders(), timeout: 15000 }
    );
    return response.data?.data ?? null;
  } catch (error: any) {
    if (error?.response?.status === 400 || error?.response?.status === 404) {
      return null;
    }
    throw error;
  }
};

export const isListingFeeReference = async (reference: string | null | undefined, metadata?: any): Promise<boolean> => {
  if (metadata?.purpose === 'listing_fee') return true;
  if (!reference) return false;
  const result = await pool.query('SELECT 1 FROM listing_payments WHERE reference = $1', [reference]);
  return result.rows.length > 0;
};

// ---------------------------------------------------------------------------
// Fulfilment
// ---------------------------------------------------------------------------

export type FulfilOutcome = 'fulfilled' | 'already_fulfilled' | 'not_found' | 'not_successful' | 'mismatch';

/**
 * Idempotent: safe to call from the callback, the status endpoint and the
 * webhook for the same reference, in any order.
 */
export const fulfillListingPayment = async (reference: string, paystackData: any): Promise<FulfilOutcome> => {
  const client = await pool.connect();
  let published: { student_id: string; listing_type: ListingType; listing_id: number; title: string } | null = null;
  let outcome: FulfilOutcome;

  try {
    await client.query('BEGIN');

    const paymentResult = await client.query<ListingPaymentRow>(
      'SELECT * FROM listing_payments WHERE reference = $1 FOR UPDATE',
      [reference]
    );
    const payment = paymentResult.rows[0];

    if (!payment) {
      outcome = 'not_found';
    } else if (payment.status === 'success') {
      outcome = 'already_fulfilled';
    } else if (paystackData?.status !== 'success') {
      if (paystackData?.status === 'failed' && payment.status === 'pending') {
        await client.query(
          `UPDATE listing_payments SET status = 'failed', updated_at = NOW() WHERE id = $1`,
          [payment.id]
        );
      }
      outcome = 'not_successful';
    } else if (
      Number(paystackData.amount) !== Number(payment.amount_pesewas) ||
      String(paystackData.currency || 'GHS').toUpperCase() !== String(payment.currency).toUpperCase()
    ) {
      console.warn(
        `❌ Listing fee mismatch - ref: ${reference}, expected ${payment.amount_pesewas} ${payment.currency}, got ${paystackData.amount} ${paystackData.currency}`
      );
      outcome = 'mismatch';
    } else {
      const paidAt = paystackData.paid_at || paystackData.paidAt || null;
      await client.query(
        `UPDATE listing_payments
            SET status = 'success',
                paid_at = COALESCE($2::timestamptz, NOW()),
                channel = $3,
                paystack_transaction_id = $4,
                updated_at = NOW()
          WHERE id = $1`,
        [payment.id, paidAt, paystackData.channel ?? null, paystackData.id ?? null]
      );

      const table = LISTING_TABLE[payment.listing_type];
      const listingResult = await client.query(
        `UPDATE ${table}
            SET status = 'available', last_bumped_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND student_id = $2 AND status = 'pending_payment'
          RETURNING id, title, student_id`,
        [payment.listing_id, payment.student_id]
      );

      if (listingResult.rows[0]) {
        published = {
          student_id: listingResult.rows[0].student_id,
          listing_type: payment.listing_type,
          listing_id: listingResult.rows[0].id,
          title: listingResult.rows[0].title,
        };
      } else {
        // Paid, but the listing was deleted or already published another way.
        console.warn(`⚠️ Listing fee ${reference} paid but ${payment.listing_type} ${payment.listing_id} was not awaiting payment`);
      }

      outcome = 'fulfilled';
      console.log(`✅ Listing fee paid - ref: ${reference}, ${payment.listing_type} ${payment.listing_id}`);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  if (published) {
    notificationService
      .createListingPublishedNotification(published.student_id, published.listing_type, published.listing_id, published.title)
      .catch((err) => console.error('⚠️ Failed to send listing published notification:', err));
  }

  return outcome;
};

/** If the payment is still pending, ask Paystack and fulfil it if it has been paid. */
export const reconcile = async (reference: string): Promise<void> => {
  const result = await pool.query<{ status: string }>(
    'SELECT status FROM listing_payments WHERE reference = $1',
    [reference]
  );
  if (result.rows[0]?.status !== 'pending') return;

  try {
    const data = await verifyWithPaystack(reference);
    if (data) {
      await fulfillListingPayment(reference, data);
    }
  } catch (error) {
    console.error(`⚠️ Could not reconcile listing fee ${reference}:`, error);
  }
};

export interface ListingPaymentStatus extends ListingPaymentRow {
  listing_status: string | null;
}

export const getPaymentStatus = async (reference: string): Promise<ListingPaymentStatus | null> => {
  const result = await pool.query<ListingPaymentStatus>(
    `SELECT lp.*, COALESCE(p.status, s.status) AS listing_status
       FROM listing_payments lp
       LEFT JOIN products p ON lp.listing_type = 'product' AND p.id = lp.listing_id
       LEFT JOIN services s ON lp.listing_type = 'service' AND s.id = lp.listing_id
      WHERE lp.reference = $1`,
    [reference]
  );
  return result.rows[0] ?? null;
};

// ---------------------------------------------------------------------------
// Starting a payment
// ---------------------------------------------------------------------------

// Re-opening checkout within this window reuses the same Paystack link, so a
// seller who taps "Pay" twice can't end up paying twice.
const REUSE_CHECKOUT_MINUTES = 30;

export type InitializeResult =
  | { published_free: true; listing_type: ListingType; listing_id: number }
  | { published_free: false; already_paid: true; reference: string; listing_type: ListingType; listing_id: number }
  | {
      published_free: false;
      already_paid: false;
      reference: string;
      authorization_url: string;
      amount_pesewas: number;
      listing_type: ListingType;
      listing_id: number;
    };

export const initializeListingPayment = async (
  studentId: string,
  listingType: ListingType,
  listingId: number
): Promise<InitializeResult> => {
  const table = LISTING_TABLE[listingType];

  const listingResult = await pool.query(
    `SELECT id, student_id, title, status FROM ${table} WHERE id = $1`,
    [listingId]
  );
  const listing = listingResult.rows[0];
  if (!listing || String(listing.student_id) !== String(studentId)) {
    throw new ListingFeeError(404, 'Listing not found');
  }
  if (listing.status !== 'pending_payment') {
    throw new ListingFeeError(409, 'This ad is already published');
  }

  // A seller may have paid already but never made it back to the app.
  const pendingResult = await pool.query<ListingPaymentRow>(
    `SELECT * FROM listing_payments
      WHERE listing_type = $1 AND listing_id = $2 AND student_id = $3 AND status = 'pending'
      ORDER BY created_at DESC`,
    [listingType, listingId, studentId]
  );
  for (const pending of pendingResult.rows.slice(0, 5)) {
    await reconcile(pending.reference);
    const refreshed = await getPaymentStatus(pending.reference);
    if (refreshed?.status === 'success') {
      return { published_free: false, already_paid: true, reference: pending.reference, listing_type: listingType, listing_id: listingId };
    }
  }

  // An old free ad may have aged out of the window since this one was posted.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (await hasFreeSlot(client, studentId)) {
      const updated = await client.query(
        `UPDATE ${table}
            SET status = 'available', last_bumped_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND student_id = $2 AND status = 'pending_payment'
          RETURNING id`,
        [listingId, studentId]
      );
      if (updated.rows[0]) {
        await recordFreeClaim(client, studentId, listingType, listingId);
        await client.query('COMMIT');
        return { published_free: true, listing_type: listingType, listing_id: listingId };
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const recent = pendingResult.rows.find(
    (row) =>
      row.authorization_url &&
      Date.now() - new Date(row.created_at).getTime() < REUSE_CHECKOUT_MINUTES * 60 * 1000
  );
  if (recent?.authorization_url) {
    return {
      published_free: false,
      already_paid: false,
      reference: recent.reference,
      authorization_url: recent.authorization_url,
      amount_pesewas: recent.amount_pesewas,
      listing_type: listingType,
      listing_id: listingId,
    };
  }

  const studentResult = await pool.query('SELECT email FROM students WHERE student_id = $1', [studentId]);
  const email = studentResult.rows[0]?.email;
  if (!email) {
    throw new ListingFeeError(400, 'Your account has no email address for the payment receipt');
  }

  const amount = getListingFeePesewas();
  const reference = `LST-${listingType === 'product' ? 'P' : 'S'}-${listingId}-${crypto.randomBytes(6).toString('hex')}`;
  const callbackUrl = `${getBackendBaseUrl()}/api/listing-fees/callback`;

  const paystackResponse = await axios.post(
    'https://api.paystack.co/transaction/initialize',
    {
      email,
      amount,
      currency: 'GHS',
      reference,
      callback_url: callbackUrl,
      metadata: {
        purpose: 'listing_fee',
        student_id: studentId,
        listing_type: listingType,
        listing_id: listingId,
        cancel_action: `${callbackUrl}?reference=${encodeURIComponent(reference)}&cancelled=1`,
        custom_fields: [
          { display_name: 'Ad', variable_name: 'listing_title', value: String(listing.title ?? '') },
        ],
      },
    },
    { headers: paystackHeaders(), timeout: 15000 }
  );

  const authorizationUrl: string | undefined = paystackResponse.data?.data?.authorization_url;
  if (!authorizationUrl) {
    throw new ListingFeeError(502, 'Could not start the payment. Please try again.');
  }

  await pool.query(
    `INSERT INTO listing_payments
       (reference, student_id, listing_type, listing_id, listing_title, amount_pesewas, currency, status, authorization_url)
     VALUES ($1, $2, $3, $4, $5, $6, 'GHS', 'pending', $7)`,
    [reference, studentId, listingType, listingId, listing.title ?? null, amount, authorizationUrl]
  );

  console.log(`📍 Listing fee checkout started - ref: ${reference}, ${listingType} ${listingId}, student ${studentId}`);

  return {
    published_free: false,
    already_paid: false,
    reference,
    authorization_url: authorizationUrl,
    amount_pesewas: amount,
    listing_type: listingType,
    listing_id: listingId,
  };
};

export const buildAppReturnLink = (reference: string): string =>
  `${getAppDeepLinkScheme()}://listing-payment?reference=${encodeURIComponent(reference)}`;

// ---------------------------------------------------------------------------
// Admin reporting
// ---------------------------------------------------------------------------

export const getRevenueSummary = async () => {
  const result = await pool.query(`
    SELECT
      COALESCE(SUM(amount_pesewas) FILTER (WHERE status = 'success'), 0)::bigint AS total_pesewas,
      COUNT(*) FILTER (WHERE status = 'success')::int AS paid_ads,
      COALESCE(SUM(amount_pesewas) FILTER (WHERE status = 'success' AND paid_at >= date_trunc('month', NOW())), 0)::bigint AS month_pesewas,
      COUNT(*) FILTER (WHERE status = 'success' AND paid_at >= date_trunc('month', NOW()))::int AS month_paid_ads
    FROM listing_payments
  `);
  const row = result.rows[0];
  return {
    currency: 'GHS',
    total_pesewas: Number(row.total_pesewas),
    paid_ads: Number(row.paid_ads),
    month_pesewas: Number(row.month_pesewas),
    month_paid_ads: Number(row.month_paid_ads),
    fee_pesewas: getListingFeePesewas(),
    free_limit: getFreeListingLimit(),
    window_days: getFreeListingWindowDays(),
  };
};

export const getRecentPayments = async (limit: number, offset: number, includeAll: boolean) => {
  const result = await pool.query(
    `SELECT lp.id, lp.reference, lp.student_id, st.first_name, st.last_name,
            lp.listing_type, lp.listing_id, lp.listing_title, lp.amount_pesewas, lp.currency,
            lp.status, lp.channel, lp.paid_at, lp.created_at
       FROM listing_payments lp
       LEFT JOIN students st ON st.student_id = lp.student_id
      WHERE ($3::boolean OR lp.status = 'success')
      ORDER BY COALESCE(lp.paid_at, lp.created_at) DESC
      LIMIT $1 OFFSET $2`,
    [limit, offset, includeAll]
  );
  return result.rows;
};
