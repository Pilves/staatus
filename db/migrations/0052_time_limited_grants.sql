-- M33-WP1 (ADR 0032). The admin's free grant can end: `valid_until` null is
-- today's open-ended grant, a past value is no grant at all. `kind` tells a
-- 14-day trial from a complimentary grant; existing rows take the default and
-- stay complimentary with no end. The reminder stamps record which owner
-- reminders were queued for the current end date so a rerun never resends.
--
-- Hand-written and idempotent per ADR 0013. Numbered 0052 because 0049-0051
-- are held by packages in flight; the journal allows gaps.
ALTER TABLE "public"."business_modules" ADD COLUMN IF NOT EXISTS "valid_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "public"."business_modules" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'complimentary' NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."business_modules" ADD COLUMN IF NOT EXISTS "reminded_7d_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "public"."business_modules" ADD COLUMN IF NOT EXISTS "reminded_1d_at" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."business_modules" ADD CONSTRAINT "business_modules_kind_ck" CHECK ("business_modules"."kind" in ('complimentary', 'trial'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."business_modules" ADD CONSTRAINT "business_modules_trial_end_ck" CHECK ("business_modules"."kind" <> 'trial' or "business_modules"."valid_until" is not null);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- The reminder mail queue. pg-boss 12.33.0, schema 42; queue creation belongs
-- to migrations, guarded like 0026 so a re-run stays harmless.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name = 'billing-free-access-reminder') THEN
    PERFORM pgboss.create_queue('billing-free-access-reminder', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
  END IF;
END $$;
