import { Request, Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware.js';
import { ADMIN_STUDENT_ID } from '../config/listingFees.js';
import {
  ListingFeeError,
  buildAppReturnLink,
  getPaymentStatus,
  getQuota,
  getRecentPayments,
  getRevenueSummary,
  initializeListingPayment,
  isListingType,
  reconcile,
} from '../services/listingFeeService.js';
import { ListingPaymentPageState, renderListingPaymentResultPage } from '../views/listingPaymentResultPage.js';

const sendError = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof ListingFeeError) {
    res.status(error.status).json({ success: false, error: error.message });
    return;
  }
  console.error(`❌ ${fallback}:`, error);
  res.status(500).json({ success: false, error: fallback });
};

// GET /api/listing-fees/quota
export const getListingQuota = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const studentId = String(req.user?.student_id ?? '');
    if (!studentId) {
      res.status(401).json({ success: false, error: 'Unauthenticated' });
      return;
    }
    const quota = await getQuota(studentId);
    res.json({ success: true, quota });
  } catch (error) {
    sendError(res, error, 'Failed to load ad quota');
  }
};

// POST /api/listing-fees/initialize { listing_type, listing_id }
export const initializeListingFee = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const studentId = String(req.user?.student_id ?? '');
    if (!studentId) {
      res.status(401).json({ success: false, error: 'Unauthenticated' });
      return;
    }

    const { listing_type: listingType, listing_id: rawListingId } = req.body ?? {};
    const listingId = Number(rawListingId);
    if (!isListingType(listingType) || !Number.isInteger(listingId) || listingId <= 0) {
      res.status(400).json({ success: false, error: 'listing_type and listing_id are required' });
      return;
    }

    const result = await initializeListingPayment(studentId, listingType, listingId);
    res.json({ success: true, ...result });
  } catch (error) {
    sendError(res, error, 'Failed to start payment');
  }
};

// GET /api/listing-fees/status/:reference
export const getListingPaymentStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const studentId = String(req.user?.student_id ?? '');
    const reference = String(req.params.reference ?? '');

    const existing = await getPaymentStatus(reference);
    if (!existing || String(existing.student_id) !== studentId) {
      res.status(404).json({ success: false, error: 'Payment not found' });
      return;
    }

    await reconcile(reference);
    const payment = (await getPaymentStatus(reference)) ?? existing;

    res.json({
      success: true,
      reference: payment.reference,
      payment_status: payment.status,
      listing_type: payment.listing_type,
      listing_id: payment.listing_id,
      listing_title: payment.listing_title,
      listing_status: payment.listing_status,
      amount_pesewas: payment.amount_pesewas,
      authorization_url: payment.status === 'pending' ? payment.authorization_url : null,
    });
  } catch (error) {
    sendError(res, error, 'Failed to check payment');
  }
};

// GET /api/listing-fees/callback?reference=...  (Paystack redirect target, no auth)
export const listingFeeCallback = async (req: Request, res: Response): Promise<void> => {
  const reference = String(req.query.reference ?? req.query.trxref ?? '').slice(0, 100);
  const cancelled = req.query.cancelled === '1';
  let state: ListingPaymentPageState = 'unknown';
  let listingTitle: string | null = null;

  try {
    if (reference) {
      if (!cancelled) {
        await reconcile(reference);
      }
      const payment = await getPaymentStatus(reference);
      if (payment) {
        listingTitle = payment.listing_title;
        if (payment.status === 'success') state = 'success';
        else if (payment.status === 'failed') state = 'failed';
        else state = cancelled ? 'cancelled' : 'pending';
      }
    }
  } catch (error) {
    console.error(`❌ Listing fee callback error for ${reference}:`, error);
    state = 'pending';
  }

  res
    .status(200)
    .type('html')
    .set('Cache-Control', 'no-store')
    .send(renderListingPaymentResultPage({ state, listingTitle, appLink: buildAppReturnLink(reference) }));
};

const requireAdmin = (req: AuthRequest, res: Response): boolean => {
  const studentId = String(req.user?.student_id ?? '');
  if (studentId !== ADMIN_STUDENT_ID && req.user?.role !== 'admin') {
    res.status(403).json({ success: false, error: 'Access denied. Admin privileges required.' });
    return false;
  }
  return true;
};

// GET /api/listing-fees/admin/summary
export const getListingFeeAdminSummary = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!requireAdmin(req, res)) return;
  try {
    const summary = await getRevenueSummary();
    res.json({ success: true, summary });
  } catch (error) {
    sendError(res, error, 'Failed to load ad revenue');
  }
};

// GET /api/listing-fees/admin/payments?limit=&offset=&status=all
export const getListingFeeAdminPayments = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!requireAdmin(req, res)) return;
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '50'), 10) || 50, 1), 200);
    const offset = Math.max(parseInt(String(req.query.offset ?? '0'), 10) || 0, 0);
    const includeAll = req.query.status === 'all';
    const payments = await getRecentPayments(limit, offset, includeAll);
    res.json({ success: true, payments });
  } catch (error) {
    sendError(res, error, 'Failed to load ad payments');
  }
};
