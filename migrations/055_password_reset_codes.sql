-- Migration 055: "Forgot password" codes.
--
-- A 6-digit code is sent by text message (Arkesel) or email; only its
-- SHA-256 hash is stored. Codes expire after 15 minutes and allow 5 wrong
-- tries. `channel` lets the server cap text messages per account per day.
--
-- The server also creates this table at start-up
-- (src/services/passwordResetService.ts, ensurePasswordResetSchema); keep the
-- two in sync. Safe to run more than once.

BEGIN;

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

-- In case the table was created by an earlier start-up without the column.
ALTER TABLE password_reset_codes ADD COLUMN IF NOT EXISTS channel VARCHAR(10) NOT NULL DEFAULT 'email';

CREATE INDEX IF NOT EXISTS idx_password_reset_codes_student
    ON password_reset_codes (student_id, created_at DESC);

COMMIT;
