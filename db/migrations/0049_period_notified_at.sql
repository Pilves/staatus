-- M32-WP2. A republish's change alerts are held for five minutes and merged:
-- the notify job of a version superseded before it ran sends nothing, and the
-- next job diffs against the last version whose job did run. `notified_at`
-- records that a version's notify job ran (even with nobody to tell).
--
-- Hand-written and idempotent per ADR 0013. The backfill marks as notified
-- every version whose job logged a notification or ran long since (published
-- over ten minutes ago), and leaves anything newer to its own in-flight job.
ALTER TABLE "scheduling"."schedule_period" ADD COLUMN IF NOT EXISTS "notified_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "scheduling"."schedule_period" SET "notified_at" = "published_at"
WHERE "notified_at" IS NULL AND "published_at" IS NOT NULL AND (
  "published_at" < now() - interval '10 minutes'
  OR EXISTS (SELECT 1 FROM "scheduling"."notification_log" n
    WHERE n."business_id" = "schedule_period"."business_id" AND n."payload"->>'periodId' = "schedule_period"."id"::text)
);
