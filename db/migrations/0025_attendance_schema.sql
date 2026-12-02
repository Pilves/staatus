-- M7-WP1. Time and attendance gets its own Postgres schema, like scheduling:
-- a module never joins another module's tables (AGENTS.md "Module isolation").
-- `time_entry.shift_id` is therefore a plain uuid snapshot with no foreign key,
-- and the scheduled window is copied onto the entry at clock-in so variance
-- survives a republish that supersedes the shift it was taken from.
--
-- Hand-written and idempotent per ADR 0013: drizzle-kit emits neither policies
-- nor partial indexes for this schema, and the grants live in
-- `scripts/grant-attendance.sql`, applied after every `drizzle-kit migrate`.
--
-- Numbered 0025 because 0024 is reserved for M6-WP1, in flight at the time of
-- writing; the journal allows gaps, `when` is what production orders by.
CREATE SCHEMA IF NOT EXISTS "attendance";--> statement-breakpoint
DO $$
BEGIN
  CREATE TYPE "attendance"."entry_kind" AS ENUM('scheduled', 'unscheduled');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  CREATE TYPE "attendance"."entry_status" AS ENUM('open', 'closed', 'voided');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  CREATE TYPE "attendance"."correction_kind" AS ENUM('create', 'edit', 'void', 'auto_close');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."time_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"kind" "attendance"."entry_kind" NOT NULL,
	"status" "attendance"."entry_status" DEFAULT 'open' NOT NULL,
	"shift_id" uuid,
	"scheduled_start_at" timestamp with time zone,
	"scheduled_end_at" timestamp with time zone,
	"clocked_in_at" timestamp with time zone NOT NULL,
	"clocked_out_at" timestamp with time zone,
	"note" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_entry_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "time_entry_clocked_out_after_in_ck" CHECK ("attendance"."time_entry"."clocked_out_at" is null or "attendance"."time_entry"."clocked_out_at" > "attendance"."time_entry"."clocked_in_at"),
	CONSTRAINT "time_entry_open_clock_out_ck" CHECK (("attendance"."time_entry"."status" = 'open') = ("attendance"."time_entry"."clocked_out_at" is null)),
	CONSTRAINT "time_entry_scheduled_snapshot_ck" CHECK (("attendance"."time_entry"."scheduled_start_at" is null) = ("attendance"."time_entry"."kind" = 'unscheduled') and ("attendance"."time_entry"."scheduled_end_at" is null) = ("attendance"."time_entry"."kind" = 'unscheduled'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."time_entry_correction" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"time_entry_id" uuid NOT NULL,
	"kind" "attendance"."correction_kind" NOT NULL,
	"corrected_by_user_id" uuid,
	"reason" text NOT NULL,
	"before_clocked_in_at" timestamp with time zone,
	"before_clocked_out_at" timestamp with time zone,
	"after_clocked_in_at" timestamp with time zone,
	"after_clocked_out_at" timestamp with time zone,
	"before_status" "attendance"."entry_status",
	"after_status" "attendance"."entry_status",
	"corrected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_entry_correction_author_ck" CHECK ("attendance"."time_entry_correction"."corrected_by_user_id" is not null or "attendance"."time_entry_correction"."kind" = 'auto_close')
);
--> statement-breakpoint
-- Composite (x_id, business_id) keys everywhere a tenant row is referenced:
-- foreign key validation bypasses RLS, so a single-column reference would let a
-- row point at another tenant's employee or location while its own business_id
-- passed the policy (ADR 0003). `public.user` stays single-column — identity is
-- global, not tenant-scoped.
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry" ADD CONSTRAINT "time_entry_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry" ADD CONSTRAINT "time_entry_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry" ADD CONSTRAINT "time_entry_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry" ADD CONSTRAINT "time_entry_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry_correction" ADD CONSTRAINT "time_entry_correction_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry_correction" ADD CONSTRAINT "time_entry_correction_corrected_by_user_id_user_id_fk" FOREIGN KEY ("corrected_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."time_entry_correction" ADD CONSTRAINT "time_entry_correction_entry_fk" FOREIGN KEY ("time_entry_id","business_id") REFERENCES "attendance"."time_entry"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "time_entry_business_id_idx" ON "attendance"."time_entry" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "time_entry_employee_day_idx" ON "attendance"."time_entry" USING btree ("business_id","employee_id","clocked_in_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "time_entry_location_day_idx" ON "attendance"."time_entry" USING btree ("business_id","location_id","clocked_in_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "time_entry_shift_id_idx" ON "attendance"."time_entry" USING btree ("shift_id") WHERE "attendance"."time_entry"."shift_id" is not null;--> statement-breakpoint
-- The database backstop for "you are already clocked in". Partial on purpose:
-- several closed entries per employee and per shift are normal — a break is a
-- clock-out followed by a clock-in — and only the open one is exclusive.
CREATE UNIQUE INDEX IF NOT EXISTS "time_entry_one_open_uq" ON "attendance"."time_entry" USING btree ("employee_id") WHERE "attendance"."time_entry"."status" = 'open';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "time_entry_correction_business_id_idx" ON "attendance"."time_entry_correction" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "time_entry_correction_time_entry_id_idx" ON "attendance"."time_entry_correction" USING btree ("time_entry_id");--> statement-breakpoint

-- Tenant isolation. drizzle-kit does not emit policies, so both attendance
-- tables get ENABLE + FORCE ROW LEVEL SECURITY and the same predicate every
-- scheduling table carries (0007). The nullif() is load-bearing: on a pooled
-- connection that has already served a tenant, current_setting(..., true)
-- returns '' rather than NULL, and ''::uuid throws instead of denying.
ALTER TABLE "attendance"."time_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."time_entry" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."time_entry";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."time_entry"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "attendance"."time_entry_correction" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."time_entry_correction" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."time_entry_correction";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."time_entry_correction"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint

-- Last, and used by nothing below it. `ADD VALUE` runs inside drizzle's
-- transaction, which PostgreSQL allows only as long as the new label is not
-- *used* in that transaction (same reasoning as 0016).
ALTER TYPE "public"."module_name" ADD VALUE IF NOT EXISTS 'attendance';
