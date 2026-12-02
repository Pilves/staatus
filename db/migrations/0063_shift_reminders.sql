-- M34-WP4: shift reminders. A person's lead time on the account row and the
-- stamp on the assignment that says the reminder went out. Hand-written and
-- idempotent per ADR 0013.
ALTER TABLE "public"."user" ADD COLUMN IF NOT EXISTS "shift_reminder_minutes" integer;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."user" ADD CONSTRAINT "user_shift_reminder_minutes_check" CHECK ("shift_reminder_minutes" IN (60, 120, 720, 1440));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment" ADD COLUMN IF NOT EXISTS "reminded_at" timestamp with time zone;
