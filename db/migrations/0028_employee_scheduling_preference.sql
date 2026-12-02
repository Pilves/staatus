-- Employee scheduling preference (M6-WP11, Scheduling.md §3.4 step 7, §3.8).
--
-- Each employee chooses how the generator should shape their weeks: `stable`
-- prefers the weekday, start time, location and role they already worked in
-- recent published weeks, `varied` prefers the patterns they repeated least,
-- and `balanced` is the historical fair-hours behaviour.
--
-- Soft only. The column feeds a tiebreaker that runs after every hard filter
-- and after the hours-fairness sort, so it can never put someone on a shift
-- eligibility, availability, leave, rest or hour limits reject. `balanced`
-- scores zero for every candidate, which is why the default leaves existing
-- tenants generating exactly the schedules they generated before.
--
-- Additive and idempotent (ADR 0013).
DO $$
BEGIN
  CREATE TYPE "public"."scheduling_preference" AS ENUM('stable', 'balanced', 'varied');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "scheduling_preference" "public"."scheduling_preference"
  DEFAULT 'balanced' NOT NULL;
