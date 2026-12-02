-- M42-WP1, ADR 0045. A business counts its people's hours limits a week (the
-- default, today's behaviour) or a calendar month; the employee columns keep
-- their names and are read in the business's basis. A monthly wish can pass
-- 168, so the wish's ceiling rises to a month's hours. Hand-written and
-- idempotent per ADR 0013.
ALTER TABLE "public"."business" ADD COLUMN IF NOT EXISTS "hours_basis" varchar(8) DEFAULT 'week' NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "public"."business" ADD CONSTRAINT "business_hours_basis_ck" CHECK ("public"."business"."hours_basis" in ('week', 'month'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "public"."employee" DROP CONSTRAINT IF EXISTS "employee_desired_weekly_hours_ck";
--> statement-breakpoint
ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_desired_weekly_hours_ck" CHECK ("public"."employee"."desired_weekly_hours" is null or "public"."employee"."desired_weekly_hours" between 1 and 744);
