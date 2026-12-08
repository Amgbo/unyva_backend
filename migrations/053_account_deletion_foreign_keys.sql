-- Migration 053: let student accounts (and their listings) be deleted.
--
-- Several tables point at students, products or services without an
-- ON DELETE rule, so the database refused to delete a student who had ever
-- placed or received an order, made a delivery, or used Companion:
--   orders.customer_id / seller_id / product_id
--   deliveries.customer_id / seller_id / delivery_person_id
--   sessions.started_by / confirmed_by / ended_by
--   reviews.reviewer_id (Companion), companion_messages.sender_id / receiver_id
-- That made account deletion (required by the App Store and Google Play) fail.
--
-- Every such foreign key is changed to ON DELETE SET NULL, so the other
-- person keeps their order, delivery or conversation, with the deleted
-- student's link cleared. A key column that is part of a primary key cannot
-- be NULL, so those use ON DELETE CASCADE instead.
--
-- It looks the keys up in the catalogue instead of naming them, so it also
-- covers tables created outside the migrations. Keys that already have an
-- ON DELETE rule are left alone. Safe to run more than once.

BEGIN;

DO $$
DECLARE
  fk RECORD;
  col TEXT;
  ref_col TEXT;
  in_primary_key BOOLEAN;
  rule TEXT;
BEGIN
  FOR fk IN
    SELECT c.conname,
           c.conrelid,
           c.confrelid,
           c.conkey,
           c.confkey,
           c.conrelid::regclass AS tbl,
           c.confrelid::regclass AS ref
      FROM pg_constraint c
     WHERE c.contype = 'f'
       AND c.confdeltype IN ('a', 'r')          -- NO ACTION / RESTRICT
       AND c.confrelid IN (
             SELECT to_regclass(t)
               FROM unnest(ARRAY['public.students', 'public.products', 'public.services']) AS t
              WHERE to_regclass(t) IS NOT NULL
           )
  LOOP
    IF array_length(fk.conkey, 1) <> 1 THEN
      RAISE NOTICE 'Skipping multi-column foreign key % on %', fk.conname, fk.tbl;
      CONTINUE;
    END IF;

    SELECT attname INTO col FROM pg_attribute WHERE attrelid = fk.conrelid AND attnum = fk.conkey[1];
    SELECT attname INTO ref_col FROM pg_attribute WHERE attrelid = fk.confrelid AND attnum = fk.confkey[1];

    SELECT EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indrelid = fk.conrelid AND i.indisprimary AND fk.conkey[1] = ANY (i.indkey)
    ) INTO in_primary_key;

    IF in_primary_key THEN
      rule := 'CASCADE';
    ELSE
      rule := 'SET NULL';
      EXECUTE format('ALTER TABLE %s ALTER COLUMN %I DROP NOT NULL', fk.tbl, col);
    END IF;

    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.tbl, fk.conname);
    EXECUTE format(
      'ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %s (%I) ON DELETE %s',
      fk.tbl, fk.conname, col, fk.ref, ref_col, rule
    );
    RAISE NOTICE '%.% -> %: now ON DELETE %', fk.tbl, col, fk.ref, rule;
  END LOOP;
END $$;

COMMIT;
