-- Migration 054: reporting and blocking (App Store guideline 1.2, Google Play
-- user-generated content policy).
--
-- content_reports: what students report and what the admin decided.
-- user_blocks: who blocked whom; blocked pairs cannot message each other and
-- the blocker no longer sees the other's listings.
--
-- The server also creates these at start-up (src/services/moderationService.ts,
-- ensureModerationSchema); keep the two in sync. Safe to run more than once.

BEGIN;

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

COMMIT;
