-- M56-WP18. A team message that repeats monthly: its day of the month and its
-- minute past local midnight, and the days-off dates its text names, which
-- each send moves forward. Null on a one-off message. Idempotent per ADR 0013.
ALTER TABLE "scheduling"."manager_message" ADD COLUMN IF NOT EXISTS "repeat_day" smallint;--> statement-breakpoint
ALTER TABLE "scheduling"."manager_message" ADD COLUMN IF NOT EXISTS "repeat_minute" smallint;--> statement-breakpoint
ALTER TABLE "scheduling"."manager_message" ADD COLUMN IF NOT EXISTS "preset_start" date;--> statement-breakpoint
ALTER TABLE "scheduling"."manager_message" ADD COLUMN IF NOT EXISTS "preset_end" date;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "scheduling"."manager_message" ADD CONSTRAINT "manager_message_repeat_ck"
    CHECK (("repeat_day" is null and "repeat_minute" is null) or ("repeat_day" between 1 and 31 and "repeat_minute" between 0 and 1439));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "scheduling"."manager_message" ADD CONSTRAINT "manager_message_preset_ck"
    CHECK (("preset_start" is null) = ("preset_end" is null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
