-- M56-WP2, ADR 0059. A shift carries a planned unpaid break in minutes, and the
-- business a rule for the break a new shift takes: 30 minutes on a shift longer
-- than six hours (TLS §47), 0 minutes turning it off. Every existing shift keeps
-- 0, so no published schedule or paid period changes under anyone; the rule
-- applies to shifts created from here on. Hand-written and idempotent per ADR 0013.
ALTER TABLE "public"."business" ADD COLUMN IF NOT EXISTS "default_break_minutes" smallint DEFAULT 30 NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."business" ADD COLUMN IF NOT EXISTS "break_after_minutes" smallint DEFAULT 360 NOT NULL;
--> statement-breakpoint
ALTER TABLE "scheduling"."shift" ADD COLUMN IF NOT EXISTS "break_minutes" smallint DEFAULT 0 NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "public"."business" ADD CONSTRAINT "business_break_rule_ck" CHECK ("public"."business"."default_break_minutes" between 0 and 240 and "public"."business"."break_after_minutes" between 0 and 1440 and ("public"."business"."default_break_minutes" = 0 or "public"."business"."default_break_minutes" < "public"."business"."break_after_minutes"));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_break_minutes_ck" CHECK ("scheduling"."shift"."break_minutes" between 0 and 240);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
