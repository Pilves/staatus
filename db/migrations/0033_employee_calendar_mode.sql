-- Employee Google Calendar mode (M15-WP2, Scheduling.md §3.5, §3.8).
--
-- The employee now chooses how Google Calendar is used for them: `off`,
-- `own` (invited as a guest on their own published shifts, the behaviour
-- `gcal_email` always had) or `team` (reader access on the team calendar of
-- every location they belong to, and no guest invite). The address stays in
-- `gcal_email`; the owner no longer writes it.
--
-- Everyone who already had an address was being invited to their shifts, so
-- they start in `own`. Erased rows carry '[deleted]' there and stay `off`.
-- `public.employee` has FORCE ROW LEVEL SECURITY and a migration runs with no
-- tenant context, so the backfill needs the temporary policy `0015` used.
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "calendar_mode" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_calendar_mode_ck"
    CHECK ("calendar_mode" IN ('off', 'own', 'team'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DROP POLICY IF EXISTS "migration_0033_backfill" ON "public"."employee";--> statement-breakpoint
CREATE POLICY "migration_0033_backfill" ON "public"."employee" USING (true) WITH CHECK (true);--> statement-breakpoint
UPDATE "public"."employee"
   SET "calendar_mode" = 'own'
 WHERE "gcal_email" IS NOT NULL
   AND "erased_at" IS NULL
   AND "calendar_mode" = 'off';--> statement-breakpoint
DROP POLICY "migration_0033_backfill" ON "public"."employee";--> statement-breakpoint

-- pg-boss 12.33.0, schema 42; queue creation belongs to migrations, never the
-- runtime worker. Guarded like `0026` so a re-apply is a no-op.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name = 'scheduling-calendar-access') THEN
    PERFORM pgboss.create_queue('scheduling-calendar-access', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
  END IF;
END $$;
