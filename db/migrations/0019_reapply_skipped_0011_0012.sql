-- Forward repair (ADR 0013), the same shape as 0002 and 0015.
--
-- drizzle's migrator applies a journal entry only when its `when` is newer
-- than the last `created_at` already recorded in drizzle.__drizzle_migrations.
-- `0011` (when 1789810166740) and `0012` (when 1789811232163) were numbered
-- after `0009` (1789810866950) and `0014` (1789811941512) in wall-clock terms
-- but merged after them, so production recorded 0009 / 0014 first and then
-- skipped both — verified on 2026-09-19: no `superseded` label, no
-- scheduling-publish / telegram-deliver queues, no notification columns on
-- "user". A fresh database applies every entry (the comparison is against an
-- empty table), which is why CI never saw it. Editing 0011/0012 cannot help:
-- their `when` stays below what production has recorded.
--
-- Every statement below is a no-op where 0011 and 0012 did run.

-- 0011: the retired-version status and the two publish consumers.
ALTER TYPE "scheduling"."period_status" ADD VALUE IF NOT EXISTS 'superseded';--> statement-breakpoint
-- pgboss.create_queue is INSERT ... ON CONFLICT DO NOTHING (pg-boss 12, schema 42).
SELECT pgboss.create_queue('scheduling-publish-notify', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);--> statement-breakpoint
SELECT pgboss.create_queue('scheduling-calendar-sync', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);--> statement-breakpoint

-- 0012: notification preference, Telegram link and its delivery queue.
DO $$ BEGIN
  CREATE TYPE "public"."notification_channel_preference" AS ENUM('web', 'telegram', 'whatsapp', 'email', 'google_calendar');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "notification_channel" "notification_channel_preference" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "telegram_chat_id" bigint;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "telegram_link_token_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "telegram_link_expires_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "user" ADD CONSTRAINT "user_telegram_link_token_hash_unique" UNIQUE("telegram_link_token_hash");
EXCEPTION
  WHEN duplicate_table OR duplicate_object THEN null;
END $$;--> statement-breakpoint
SELECT pgboss.create_queue('telegram-deliver', '{"policy":"standard","retryLimit":5,"retryDelay":15,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":60,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
