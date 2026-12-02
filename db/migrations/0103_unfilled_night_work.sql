SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- The generator's § 50 night-worker filter gets its own rejection
-- count. Rows from earlier runs read 0: those runs never applied the filter.
ALTER TABLE "scheduling"."unfilled_shift" ADD COLUMN IF NOT EXISTS "night_work" integer DEFAULT 0 NOT NULL;
