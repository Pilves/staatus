-- M35-WP1. A colour per person, picked by the owner from the fixed palette in
-- `lib/people/person-color.ts`; null keeps the person's shifts as they were.
-- The two calendar columns record the Google `colorId` last sent for an event,
-- so a colour change patches the existing event on the next sync and a
-- removed colour is cleared, while an event Staatus never coloured keeps any
-- colour set on it by hand in Google. Hand-written and idempotent per ADR 0013.
ALTER TABLE "public"."employee" ADD COLUMN IF NOT EXISTS "color" text;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_color_ck"
    CHECK ("color" is null or "color" in ('red', 'orange', 'yellow', 'green', 'mint', 'cyan', 'blue', 'lavender', 'purple', 'pink', 'grey'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync" ADD COLUMN IF NOT EXISTS "gcal_color_id" text;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_calendar_event" ADD COLUMN IF NOT EXISTS "color_id" text;
