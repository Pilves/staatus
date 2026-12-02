-- ADR 0015: a notification row records its delivery outcome.
--
-- Additive and idempotent (ADR 0013). `ADD VALUE IF NOT EXISTS` is a no-op on
-- a database that already has the value, and the new value is never used in
-- this transaction — Postgres forbids that, not the ALTER itself.
ALTER TYPE "scheduling"."notification_status" ADD VALUE IF NOT EXISTS 'queued';--> statement-breakpoint
-- The recipient's own language, so a delivery job renders its text without a
-- request cookie. Nullable: an account that never chose one reads as the
-- default, and the default is Estonian.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "locale" varchar(5) DEFAULT 'et';
