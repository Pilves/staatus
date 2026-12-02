CREATE TYPE "public"."notification_channel_preference" AS ENUM('web', 'telegram', 'whatsapp', 'email', 'google_calendar');--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "notification_channel" "notification_channel_preference" DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "telegram_chat_id" bigint;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "telegram_link_token_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "telegram_link_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_telegram_link_token_hash_unique" UNIQUE("telegram_link_token_hash");--> statement-breakpoint
-- pg-boss 12.33.0, schema 42; queue creation belongs to migrations, never the runtime worker.
-- Retries are generous because Telegram answers 429 under its own rate limits.
SELECT pgboss.create_queue('telegram-deliver', '{"policy":"standard","retryLimit":5,"retryDelay":15,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":60,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
