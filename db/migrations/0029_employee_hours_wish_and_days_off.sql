-- Employee hours wish and self-service days off (M10-WP14, Scheduling.md §3.3,
-- §3.4 step 7, §3.8, ADR 0019).
--
-- `desired_weekly_hours` is how many hours a week the employee would like,
-- set by the employee only. A taste, not a limit: the generator divides hours
-- already assigned by it in the step 7 sort, after every hard filter, and the
-- owner's `min_weekly_hours` / `max_weekly_hours` stay the law it is clamped
-- to. Null (every existing row) keeps the tenant generating exactly the
-- schedules it generated before.
--
-- `set_by_employee` marks a whole-day "unavailable" exception the employee
-- entered from the portal, so the employee can clear their own and never one
-- the owner entered or one approved leave created. The partial unique index
-- makes a double tap one row.
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "desired_weekly_hours" integer;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_desired_weekly_hours_ck"
    CHECK ("desired_weekly_hours" IS NULL OR "desired_weekly_hours" BETWEEN 1 AND 168);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_exception"
  ADD COLUMN IF NOT EXISTS "set_by_employee" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "availability_exception_day_off_uq"
  ON "scheduling"."availability_exception" USING btree ("employee_id", "exception_date")
  WHERE "scheduling"."availability_exception"."set_by_employee";
