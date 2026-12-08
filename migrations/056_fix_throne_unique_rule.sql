-- Migration 056: one holder per throne type per week.
--
-- 021 made thrones unique on (student_id, week_start), so a student could
-- hold only one throne in a week, and the code's
-- ON CONFLICT (student_id, throne_type_id, week_start) matched no rule, which
-- made every throne insert fail. The rule that matters is one winner per
-- throne type per week.
--
-- The code also works before this migration (it inserts with a plain
-- ON CONFLICT DO NOTHING), but until then a student who wins two thrones in
-- the same week only keeps the first. Safe to run more than once.

BEGIN;

ALTER TABLE thrones DROP CONSTRAINT IF EXISTS thrones_unique_student_week;

-- Keep the first holder if a type was ever awarded twice for the same week.
DELETE FROM thrones a
 USING thrones b
 WHERE a.throne_type_id = b.throne_type_id
   AND a.week_start = b.week_start
   AND a.id > b.id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_thrones_type_week ON thrones (throne_type_id, week_start);

COMMIT;
