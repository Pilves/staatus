ALTER TYPE "scheduling"."period_status" ADD VALUE 'superseded';--> statement-breakpoint
-- pg-boss 12.33.0, schema 42; queue creation belongs to migrations, never the runtime worker.
-- Publish only inserts the job rows (§3.1 step 4) — delivery is M2.
SELECT pgboss.create_queue('scheduling-publish-notify', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);--> statement-breakpoint
SELECT pgboss.create_queue('scheduling-calendar-sync', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
