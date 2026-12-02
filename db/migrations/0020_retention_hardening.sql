-- Retention hardening (M4-WP7). Three guards §2.5 assumed and nothing enforced.
--
-- 1. `business.data_retention_weeks` has been `integer NOT NULL DEFAULT 156`
--    since `0000` with no floor. The retention sweep (`lib/jobs/retention.ts`)
--    multiplies it into a cutoff, so `0` means "anonymise every inactive
--    employee on the next run" — irreversibly, because erasure overwrites.
--    M4-WP6 shipped with that noted as an unguarded foot-gun.
--
--    BACKFILL DECISION: rows below the new floor are raised to 156, the
--    column default, not to 4. No application path writes this column today
--    (the admin create route drops it and normalises to the default), so a
--    value below 4 can only have been set by hand, and 0 in particular reads
--    as an accident rather than a policy. Raising to 4 would honour the
--    accident — anyone inactive for a month would still be swept on the next
--    run — while 156 is the value every row created through the app already
--    carries and the only one that destroys nothing. A business that really
--    wants a short window sets it deliberately once a validated write path
--    exists. `public.business` is the tenant root and carries no RLS
--    (`0000`), so this UPDATE needs no temporary policy.
--
--    The overwrite is the only record of what the value used to be — a
--    deliberate 3 becomes 156 and nothing but a backup remembers otherwise —
--    so each one is raised as a NOTICE and kept by the deploy log.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    UPDATE "business" b SET "data_retention_weeks" = 156
      FROM (SELECT "id", "subdomain", "data_retention_weeks" AS was
              FROM "business" WHERE "data_retention_weeks" < 4) old
     WHERE b."id" = old."id"
    RETURNING b."id" AS id, old."subdomain" AS subdomain, old."was" AS was
  LOOP
    RAISE NOTICE 'migration_0020: business % (%) data_retention_weeks % -> 156', r.id, r.subdomain, r.was;
  END LOOP;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "business"
    ADD CONSTRAINT "business_data_retention_weeks_ck" CHECK ("data_retention_weeks" >= 4);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

-- `scheduling.gdpr_erasure_requests`, `scheduling.leave_request` and
-- `scheduling.shift_swap_request` all have FORCE ROW LEVEL SECURITY (`0007`),
-- which applies to the table owner too, and a migration runs with no
-- `app.current_business_id` — so every statement below would silently match
-- zero rows without these (`0015`).
DROP POLICY IF EXISTS "migration_0020_backfill" ON "scheduling"."gdpr_erasure_requests";--> statement-breakpoint
CREATE POLICY "migration_0020_backfill" ON "scheduling"."gdpr_erasure_requests" USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS "migration_0020_backfill" ON "scheduling"."leave_request";--> statement-breakpoint
CREATE POLICY "migration_0020_backfill" ON "scheduling"."leave_request" USING (true) WITH CHECK (true);--> statement-breakpoint
DROP POLICY IF EXISTS "migration_0020_backfill" ON "scheduling"."shift_swap_request";--> statement-breakpoint
CREATE POLICY "migration_0020_backfill" ON "scheduling"."shift_swap_request" USING (true) WITH CHECK (true);--> statement-breakpoint

-- 2. One erasure record per person. `createErasureRequest` inserted without a
--    guard, so a second row for the same employee was reachable two ways: an
--    owner clicking twice, and — the one that matters — the retention sweep
--    logging its own row (`requested_by_user_id` null) for someone an owner
--    then files a real Article 17 request about afterwards, because the form
--    on `/owner/gdpr` lists anonymised employees like any other.
--
--    DECISION: DO NOT DEDUPE. ABORT. Collapsing a group means choosing a row
--    to delete, and in the sweep-then-request case the row that loses is the
--    subject request: the fact that a person exercised Article 17, who filed
--    it, and an OPEN 30-day clock that `findOverdueErasureRequests` would stop
--    seeing. AGENTS.md requires every erasure request to be logged, and this
--    table IS the log. Under the premise that production holds no duplicates
--    this guard is a no-op and changes nothing; if the premise is wrong,
--    `ops/deploy.sh` runs `set -euo pipefail` and migrate happens before the
--    container swap, so the deploy aborts with the previous container still
--    serving and a human resolves it by hand. On a migration that cannot be
--    rolled back, failing loudly beats destroying silently.
--
--    This runs INSIDE the policy window above on purpose: under FORCE ROW
--    LEVEL SECURITY with no `app.current_business_id` the count would see zero
--    rows and pass vacuously, which is worse than having no guard at all.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "scheduling"."gdpr_erasure_requests"
              GROUP BY "employee_id" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'duplicate gdpr_erasure_requests rows exist; resolve by hand before applying 0020';
  END IF;
END $$;--> statement-breakpoint

-- 3. Free text can name a person, so erasure has to reach it. Rows whose
--    erasure was already fulfilled before this migration still carry the
--    subject's name in a note; the new `anonymiseEmployee` covers every
--    erasure from here on, and this catches the backlog once. Same sentinel,
--    same rule as the code: a leave note belongs to its requester, and a swap
--    note is anonymised when the erased employee is EITHER party — the note
--    is written by the requester but routinely names the counterparty, and
--    free text cannot be inspected for which. Only rows attached to a
--    FULFILLED erasure are touched; an open request has not been executed yet.
UPDATE "scheduling"."leave_request" l
   SET "note" = '[deleted]'
 WHERE l."note" IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM "scheduling"."gdpr_erasure_requests" g
      WHERE g."employee_id" = l."employee_id"
        AND g."business_id" = l."business_id"
        AND g."fulfilled_at" IS NOT NULL
   );--> statement-breakpoint
UPDATE "scheduling"."shift_swap_request" r
   SET "note" = '[deleted]'
 WHERE r."note" IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM "scheduling"."gdpr_erasure_requests" g
      WHERE g."business_id" = r."business_id"
        AND g."fulfilled_at" IS NOT NULL
        AND g."employee_id" IN (r."requested_by_employee_id", r."target_employee_id")
   );--> statement-breakpoint

DROP POLICY IF EXISTS "migration_0020_backfill" ON "scheduling"."gdpr_erasure_requests";--> statement-breakpoint
DROP POLICY IF EXISTS "migration_0020_backfill" ON "scheduling"."leave_request";--> statement-breakpoint
DROP POLICY IF EXISTS "migration_0020_backfill" ON "scheduling"."shift_swap_request";--> statement-breakpoint

DO $$
BEGIN
  ALTER TABLE "scheduling"."gdpr_erasure_requests"
    ADD CONSTRAINT "gdpr_erasure_requests_employee_id_uq" UNIQUE ("employee_id");
EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- `employee_id` is now backed by the unique constraint's own index, so the
-- plain btree `0007` created on the same column is dead weight on every write.
DROP INDEX IF EXISTS "scheduling"."gdpr_erasure_requests_employee_id_idx";
