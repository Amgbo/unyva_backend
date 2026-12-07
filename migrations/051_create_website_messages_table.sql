-- Migration 051: Messages sent from the contact forms on the Unyva company website
-- (unyva_website). Each submission is stored here and also emailed to the team.
--
-- Safe to run multiple times.

BEGIN;

CREATE TABLE IF NOT EXISTS website_messages (
    id           SERIAL PRIMARY KEY,
    name         VARCHAR(120) NOT NULL,
    email        VARCHAR(255) NOT NULL,
    organisation VARCHAR(200),
    topic        VARCHAR(100) NOT NULL DEFAULT 'General enquiry',
    message      TEXT         NOT NULL,
    status       VARCHAR(20)  NOT NULL DEFAULT 'new'
                 CHECK (status IN ('new', 'read', 'replied', 'archived')),
    ip_address   VARCHAR(64),
    created_at   TIMESTAMP    NOT NULL DEFAULT NOW(),

    CONSTRAINT website_messages_not_empty CHECK (length(trim(message)) > 0),
    CONSTRAINT website_messages_max_length CHECK (length(message) <= 5000)
);

-- Newest first, optionally filtered by status.
CREATE INDEX IF NOT EXISTS idx_website_messages_created_at
  ON website_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_website_messages_status
  ON website_messages (status, created_at DESC);

COMMIT;
