/**
 * Reporting and blocking (App Store guideline 1.2 / Google Play UGC policy):
 *   - anyone can report a listing, profile, message, review or found item;
 *   - anyone can block a user: neither can message the other, and the
 *     blocker no longer sees the blocked user's listings;
 *   - the admin reviews reports and can hide the content or remove the user.
 *
 * Tables are created here at start-up (see database-init.ts) and by
 * migrations/054_content_reports_and_blocks.sql; keep the two in sync.
 */

import { pool } from '../db.js';

export const REPORT_CONTENT_TYPES = ['product', 'service', 'user', 'message', 'review', 'found_item', 'guide'] as const;
export type ReportContentType = (typeof REPORT_CONTENT_TYPES)[number];

export const REPORT_REASONS = ['spam', 'scam', 'inappropriate', 'harassment', 'prohibited_item', 'fake_profile', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export async function ensureModerationSchema(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_reports (
      id SERIAL PRIMARY KEY,
      reporter_id VARCHAR(20) REFERENCES students(student_id) ON DELETE SET NULL,
      content_type VARCHAR(20) NOT NULL
        CHECK (content_type IN ('product', 'service', 'user', 'message', 'review', 'found_item', 'guide')),
      content_id VARCHAR(100) NOT NULL,
      reported_user_id VARCHAR(20) REFERENCES students(student_id) ON DELETE SET NULL,
      reason VARCHAR(30) NOT NULL
        CHECK (reason IN ('spam', 'scam', 'inappropriate', 'harassment', 'prohibited_item', 'fake_profile', 'other')),
      details TEXT,
      content_snapshot TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'action_taken', 'dismissed')),
      resolution VARCHAR(30),
      resolution_note TEXT,
      resolved_by VARCHAR(20),
      resolved_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_content_reports_status_created ON content_reports (status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_content_reports_reported_user ON content_reports (reported_user_id);
    -- One open report per person per item.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_content_reports_open_unique
      ON content_reports (reporter_id, content_type, content_id) WHERE status = 'open';

    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id VARCHAR(20) NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
      blocked_id VARCHAR(20) NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id <> blocked_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks (blocked_id);
  `);
}

const isMissingTable = (err: any) => err?.code === '42P01';

/** True when either person has blocked the other. */
export async function isBlockedBetween(a: string, b: string): Promise<boolean> {
  if (!a || !b || a === b) return false;
  try {
    const result = await pool.query(
      `SELECT 1 FROM user_blocks
        WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)
        LIMIT 1`,
      [String(a), String(b)]
    );
    return result.rows.length > 0;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/** Students whose content this student should not see (the ones they blocked). */
export async function getBlockedIds(studentId: string): Promise<string[]> {
  try {
    const result = await pool.query(`SELECT blocked_id FROM user_blocks WHERE blocker_id = $1`, [studentId]);
    return result.rows.map((r: any) => String(r.blocked_id));
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

async function firstRow(sql: string, params: unknown[]): Promise<any | null> {
  try {
    const result = await pool.query(sql, params);
    return result.rows[0] ?? null;
  } catch (err: any) {
    // Unknown table/column or a malformed id (e.g. text for an integer key).
    if (['42P01', '42703', '22P02'].includes(err?.code)) return null;
    throw err;
  }
}

/**
 * Who posted the reported content, and a short copy of it for the admin.
 * For messages and reviews (several tables) the app sends the author's id;
 * it is accepted only if that student exists.
 */
export async function resolveReportTarget(
  type: ReportContentType,
  contentId: string,
  claimedUserId: string | null
): Promise<{ userId: string | null; snapshot: string | null } | null> {
  switch (type) {
    case 'product': {
      const row = await firstRow(`SELECT student_id, title FROM products WHERE id = $1::int`, [contentId]);
      return row ? { userId: row.student_id ? String(row.student_id) : null, snapshot: row.title ?? null } : null;
    }
    case 'service': {
      const row = await firstRow(`SELECT student_id, title FROM services WHERE id = $1::int`, [contentId]);
      return row ? { userId: row.student_id ? String(row.student_id) : null, snapshot: row.title ?? null } : null;
    }
    case 'found_item': {
      const row = await firstRow(`SELECT student_id, title FROM found_items WHERE id = $1::int`, [contentId]);
      return row ? { userId: row.student_id ? String(row.student_id) : null, snapshot: row.title ?? null } : null;
    }
    case 'guide': {
      const row = await firstRow(`SELECT student_id FROM guides WHERE id::text = $1`, [contentId]);
      return row ? { userId: String(row.student_id), snapshot: 'Companion guide profile' } : null;
    }
    case 'user': {
      const row = await firstRow(
        `SELECT student_id, first_name, last_name FROM students WHERE student_id = $1`,
        [contentId]
      );
      return row
        ? { userId: String(row.student_id), snapshot: [row.first_name, row.last_name].filter(Boolean).join(' ') || null }
        : null;
    }
    case 'message':
    case 'review': {
      if (!claimedUserId) return { userId: null, snapshot: null };
      const row = await firstRow(`SELECT student_id FROM students WHERE student_id = $1`, [claimedUserId]);
      return { userId: row ? String(row.student_id) : null, snapshot: null };
    }
  }
}
