import { Response } from 'express';
import { pool } from '../db.js';
import type { AuthRequest } from '../middleware/authMiddleware.js';
import { ADMIN_STUDENT_ID } from '../config/listingFees.js';
import { notificationService } from '../services/notificationService.js';
import { deleteStudentAccount } from '../services/accountDeletionService.js';
import {
  REPORT_CONTENT_TYPES,
  REPORT_REASONS,
  getBlockedIds,
  resolveReportTarget,
  type ReportContentType,
  type ReportReason,
} from '../services/moderationService.js';

const MAX_DETAILS = 1000;

const isAdmin = (req: AuthRequest) =>
  String(req.user?.student_id ?? '') === ADMIN_STUDENT_ID || req.user?.role === 'admin';

const me = (req: AuthRequest) => (req.user?.student_id ? String(req.user.student_id) : '');

// ==================== REPORTS ====================

/**
 * POST /api/moderation/reports
 * { content_type, content_id, reason, details?, reported_user_id? }
 */
export const createReport = async (req: AuthRequest, res: Response): Promise<void> => {
  const reporter = me(req);
  const body = req.body ?? {};
  const type = String(body.content_type ?? '') as ReportContentType;
  const contentId = String(body.content_id ?? '').trim().slice(0, 100);
  const reason = String(body.reason ?? '') as ReportReason;
  const details = typeof body.details === 'string' ? body.details.trim().slice(0, MAX_DETAILS) : null;
  const claimedUser = body.reported_user_id != null ? String(body.reported_user_id) : null;

  if (!REPORT_CONTENT_TYPES.includes(type) || !contentId) {
    res.status(400).json({ error: 'content_type and content_id are required' });
    return;
  }
  if (!REPORT_REASONS.includes(reason)) {
    res.status(400).json({ error: `reason must be one of: ${REPORT_REASONS.join(', ')}` });
    return;
  }

  try {
    const target = await resolveReportTarget(type, contentId, claimedUser);
    if (!target) {
      res.status(404).json({ error: 'That content no longer exists' });
      return;
    }
    if (target.userId && target.userId === reporter) {
      res.status(400).json({ error: 'You cannot report your own content' });
      return;
    }

    const inserted = await pool.query(
      `INSERT INTO content_reports
         (reporter_id, content_type, content_id, reported_user_id, reason, details, content_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (reporter_id, content_type, content_id) WHERE status = 'open' DO NOTHING
       RETURNING id`,
      [reporter, type, contentId, target.userId, reason, details || null, target.snapshot]
    );

    if (inserted.rows.length > 0) {
      // Let the admin know straight away; reports must be handled within 24 hours.
      notificationService
        .createAndSend({
          user_id: ADMIN_STUDENT_ID,
          type: 'admin',
          title: 'New report to review',
          message: `A ${type.replace('_', ' ')} was reported for ${reason.replace('_', ' ')}.`,
          data: { screen: 'admin', tab: 'reports', report_id: inserted.rows[0].id },
          priority: 'high',
          delivery_methods: ['push'],
        })
        .catch((err: any) => console.warn('[moderation] Could not notify admin:', err?.message ?? err));
    }

    res.status(201).json({
      success: true,
      message: 'Thanks. Our team will review this report within 24 hours.',
    });
  } catch (err: any) {
    console.error('[moderation] createReport failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not send the report. Please try again.' });
  }
};

/** GET /api/moderation/reports?status=open|action_taken|dismissed|all (admin) */
export const listReports = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isAdmin(req)) {
    res.status(403).json({ error: 'Access denied. Admin privileges required.' });
    return;
  }
  const status = String(req.query.status ?? 'open');
  const filter = status === 'all' ? '' : 'WHERE r.status = $1';
  const params = status === 'all' ? [] : [status];

  try {
    const result = await pool.query(
      `SELECT r.*,
              CONCAT_WS(' ', rep.first_name, rep.last_name) AS reporter_name,
              CONCAT_WS(' ', tgt.first_name, tgt.last_name) AS reported_user_name,
              (SELECT COUNT(*)::int FROM content_reports o
                WHERE o.reported_user_id = r.reported_user_id AND r.reported_user_id IS NOT NULL) AS reports_against_user
         FROM content_reports r
         LEFT JOIN students rep ON rep.student_id = r.reporter_id
         LEFT JOIN students tgt ON tgt.student_id = r.reported_user_id
         ${filter}
        ORDER BY r.created_at DESC
        LIMIT 200`,
      params
    );
    res.json({ success: true, reports: result.rows });
  } catch (err: any) {
    console.error('[moderation] listReports failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not load reports' });
  }
};

/**
 * PUT /api/moderation/reports/:id (admin)
 * { action: 'dismiss' | 'hide_content' | 'remove_user', note? }
 *   hide_content: archives a reported product/service, resolves a found item
 *   remove_user: permanently deletes the reported student's account
 */
export const resolveReport = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isAdmin(req)) {
    res.status(403).json({ error: 'Access denied. Admin privileges required.' });
    return;
  }
  const id = Number.parseInt(String(req.params.id), 10);
  const action = String(req.body?.action ?? '');
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, MAX_DETAILS) : null;
  if (!Number.isInteger(id) || !['dismiss', 'hide_content', 'remove_user'].includes(action)) {
    res.status(400).json({ error: 'A valid report id and action (dismiss, hide_content, remove_user) are required' });
    return;
  }

  try {
    const found = await pool.query('SELECT * FROM content_reports WHERE id = $1', [id]);
    const report = found.rows[0];
    if (!report) {
      res.status(404).json({ error: 'Report not found' });
      return;
    }

    if (action === 'hide_content') {
      const updates: Record<string, string> = {
        product: `UPDATE products SET status = 'archived' WHERE id = $1::int`,
        service: `UPDATE services SET status = 'archived' WHERE id = $1::int`,
        found_item: `UPDATE found_items SET status = 'resolved' WHERE id = $1::int`,
      };
      const sql = updates[report.content_type];
      if (!sql) {
        res.status(400).json({
          error: 'Only listings and found items can be hidden. For messages, reviews or profiles, remove the user instead.',
        });
        return;
      }
      await pool.query(sql, [report.content_id]);
    }

    // Reports closed together with this one: the same content, or (when the
    // user is removed) everything reported about that user.
    const sameContent = await pool.query(
      `SELECT id FROM content_reports WHERE status = 'open' AND content_type = $1 AND content_id = $2`,
      [report.content_type, report.content_id]
    );
    const toClose = new Set<number>([id, ...sameContent.rows.map((r: any) => Number(r.id))]);

    if (action === 'remove_user') {
      if (!report.reported_user_id) {
        res.status(400).json({ error: 'This report is not linked to a user' });
        return;
      }
      if (String(report.reported_user_id) === ADMIN_STUDENT_ID) {
        res.status(400).json({ error: 'The admin account cannot be removed this way' });
        return;
      }
      // Collected before the delete, which clears reported_user_id on these rows.
      const aboutUser = await pool.query(
        `SELECT id FROM content_reports WHERE status = 'open' AND reported_user_id = $1`,
        [report.reported_user_id]
      );
      for (const r of aboutUser.rows) toClose.add(Number(r.id));

      const deletion = await deleteStudentAccount(String(report.reported_user_id));
      if (!deletion.ok && deletion.reason === 'linked_records') {
        res.status(409).json({ error: 'The account is still linked to other records. Run migration 053, then try again.' });
        return;
      }
    }

    const status = action === 'dismiss' ? 'dismissed' : 'action_taken';
    await pool.query(
      `UPDATE content_reports
          SET status = $1, resolution = $2, resolution_note = $3, resolved_by = $4, resolved_at = NOW()
        WHERE id = ANY($5::int[]) AND status = 'open'`,
      [status, action, note, me(req), [...toClose]]
    );

    res.json({ success: true, status, action });
  } catch (err: any) {
    console.error('[moderation] resolveReport failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not update the report' });
  }
};

// ==================== BLOCKS ====================

/** GET /api/moderation/blocks: the students I have blocked. */
export const listBlocks = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const result = await pool.query(
      `SELECT b.blocked_id AS student_id, b.created_at,
              s.first_name, s.last_name, s.profile_picture
         FROM user_blocks b
         LEFT JOIN students s ON s.student_id = b.blocked_id
        WHERE b.blocker_id = $1
        ORDER BY b.created_at DESC`,
      [me(req)]
    );
    res.json({ success: true, blocked: result.rows, blocked_ids: result.rows.map((r: any) => String(r.student_id)) });
  } catch (err: any) {
    console.error('[moderation] listBlocks failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not load blocked users' });
  }
};

/** POST /api/moderation/blocks { user_id } */
export const blockUser = async (req: AuthRequest, res: Response): Promise<void> => {
  const blocker = me(req);
  const blocked = String(req.body?.user_id ?? '').trim();
  if (!blocked) {
    res.status(400).json({ error: 'user_id is required' });
    return;
  }
  if (blocked === blocker) {
    res.status(400).json({ error: 'You cannot block yourself' });
    return;
  }
  try {
    const exists = await pool.query('SELECT 1 FROM students WHERE student_id = $1', [blocked]);
    if (exists.rows.length === 0) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    await pool.query(
      `INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [blocker, blocked]
    );
    res.status(201).json({ success: true, blocked_ids: await getBlockedIds(blocker) });
  } catch (err: any) {
    console.error('[moderation] blockUser failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not block this user' });
  }
};

/** DELETE /api/moderation/blocks/:userId */
export const unblockUser = async (req: AuthRequest, res: Response): Promise<void> => {
  const blocker = me(req);
  try {
    await pool.query('DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [
      blocker,
      String(req.params.userId ?? ''),
    ]);
    res.json({ success: true, blocked_ids: await getBlockedIds(blocker) });
  } catch (err: any) {
    console.error('[moderation] unblockUser failed:', err?.message ?? err);
    res.status(500).json({ error: 'Could not unblock this user' });
  }
};
