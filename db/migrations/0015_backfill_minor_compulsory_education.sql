-- `0009_uneven_inhumans` added `employee.compulsory_education` and meant to put
-- every minor already on file into compulsory education, because that selects the
-- strictest §43 brackets and the column's `false` default selects the loosest.
-- Its backfill matched nothing:
--
--     UPDATE "employee" SET "compulsory_education" = true WHERE "is_minor" = true;
--     -- UPDATE 0
--
-- `public.employee` has FORCE ROW LEVEL SECURITY, which applies to the table
-- owner too, and a migration runs with no `app.current_business_id`, so the
-- `tenant_isolation` predicate evaluated `business_id = NULL`. It reported
-- success while doing nothing, and `0009` succeeded, so editing that file cannot
-- help — a database that already ran it will never run it again. This is the
-- forward migration, the same shape as `0002_repair_tenant_context`.
--
-- Scoped to employees created before `0009` was even authored
-- (1789810866950 = 2026-09-19T09:41:06.950Z, from its journal entry). After the
-- column existed, `false` can be a real answer — a sixteen-year-old who has
-- finished basic education — and the employee form writes exactly that. Nothing
-- distinguishes "never chosen" from "chosen false" except predating the column,
-- so this touches only rows that could not have been chosen. Conservative on
-- purpose: it may skip a row created in the minutes between authoring and
-- applying, which leaves that row too strict rather than too permissive.
CREATE POLICY "migration_0015_backfill" ON "employee" USING (true) WITH CHECK (true);--> statement-breakpoint
UPDATE "employee"
   SET "compulsory_education" = true
 WHERE "is_minor" = true
   AND "compulsory_education" = false
   AND "created_at" < to_timestamp(1789810866950 / 1000.0);--> statement-breakpoint
DROP POLICY "migration_0015_backfill" ON "employee";
