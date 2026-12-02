-- M35-WP2. How the calendars name a shift: its times (default, today's
-- behaviour) or only the person, as an all-day item or in the time slot. The
-- application ignores the choice while the business has more than one
-- location. Hand-written and idempotent per ADR 0013.
ALTER TABLE "public"."business" ADD COLUMN IF NOT EXISTS "calendar_display" varchar(16) DEFAULT 'times' NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "public"."business" ADD CONSTRAINT "business_calendar_display_ck" CHECK ("public"."business"."calendar_display" in ('times', 'names_all_day', 'names_in_slots'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
