-- Paid listings: every seller gets a limited number of free ads in a rolling
-- window; ads beyond that are saved as 'pending_payment' until a Paystack
-- listing fee is paid.
--
-- The same changes are applied idempotently at startup by
-- ensureListingFeeSchema() in src/database-init.ts; keep the two in sync.

BEGIN;

-- Ledger of free-ad usage. Rows are intentionally NOT removed when the listing
-- is deleted, so deleting an ad never gives a free slot back early.
CREATE TABLE IF NOT EXISTS free_listing_claims (
    id SERIAL PRIMARY KEY,
    student_id VARCHAR(20) NOT NULL REFERENCES students(student_id) ON DELETE CASCADE,
    listing_type VARCHAR(10) NOT NULL CHECK (listing_type IN ('product', 'service')),
    listing_id INTEGER NOT NULL,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_free_listing_claims_student_claimed
    ON free_listing_claims(student_id, claimed_at);

-- One row per Paystack checkout started for a listing fee. Kept after account
-- deletion (student_id is nulled) because it is the admin's revenue record.
CREATE TABLE IF NOT EXISTS listing_payments (
    id SERIAL PRIMARY KEY,
    reference VARCHAR(100) NOT NULL UNIQUE,
    student_id VARCHAR(20) REFERENCES students(student_id) ON DELETE SET NULL,
    listing_type VARCHAR(10) NOT NULL CHECK (listing_type IN ('product', 'service')),
    listing_id INTEGER NOT NULL,
    listing_title TEXT,
    amount_pesewas INTEGER NOT NULL CHECK (amount_pesewas > 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'GHS',
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed')),
    authorization_url TEXT,
    channel VARCHAR(30),
    paystack_transaction_id BIGINT,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_listing_payments_student ON listing_payments(student_id);
CREATE INDEX IF NOT EXISTS idx_listing_payments_listing ON listing_payments(listing_type, listing_id);
CREATE INDEX IF NOT EXISTS idx_listing_payments_status_paid ON listing_payments(status, paid_at);

-- Allow the new 'pending_payment' status. Constraint names differ between
-- environments, so drop whichever CHECK constraints reference status.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'products'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE products DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'services'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE services DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE products ADD CONSTRAINT products_status_check
    CHECK (status IN ('draft', 'available', 'reserved', 'sold', 'archived', 'pending', 'pending_payment'));

ALTER TABLE services ADD CONSTRAINT services_status_check
    CHECK (status IN ('draft', 'available', 'reserved', 'archived', 'pending_payment'));

COMMIT;
