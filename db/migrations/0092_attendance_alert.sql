-- M56-WP6. Manager attendance alerts: each location's switches, and one row
-- per alert sent so a rerun, a worker restart or a second worker never sends
-- it again (ADR 0057). An alert is named by the attendance day it is about —
-- employee, location, tenant-local date — and its kind.
--
-- Hand-written and idempotent per ADR 0013. Composite (x_id, business_id)
-- references like every attendance table (ADR 0003). Both primary keys lead
-- with business_id, so they are also the tenant index. No alert_setting row
-- means the column defaults: the owner's 2026-10-27 decision.
DO $$
BEGIN
  CREATE TYPE "attendance"."alert_kind" AS ENUM('no_clock_in', 'auto_closed', 'time_differs', 'unscheduled', 'employee_edit');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."alert_sent" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"date" date NOT NULL,
	"kind" "attendance"."alert_kind" NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_sent_pk" PRIMARY KEY("business_id","employee_id","location_id","date","kind")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."alert_setting" (
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"no_clock_in" boolean DEFAULT true NOT NULL,
	"no_clock_in_minutes" integer DEFAULT 15 NOT NULL,
	"auto_closed" boolean DEFAULT true NOT NULL,
	"time_differs" boolean DEFAULT false NOT NULL,
	"time_differs_minutes" integer DEFAULT 15 NOT NULL,
	"unscheduled" boolean DEFAULT false NOT NULL,
	"employee_edit" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_setting_pk" PRIMARY KEY("business_id","location_id"),
	CONSTRAINT "alert_setting_no_clock_in_minutes_ck" CHECK ("attendance"."alert_setting"."no_clock_in_minutes" between 5 and 240),
	CONSTRAINT "alert_setting_time_differs_minutes_ck" CHECK ("attendance"."alert_setting"."time_differs_minutes" between 15 and 240)
);
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."alert_sent" ADD CONSTRAINT "alert_sent_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."alert_sent" ADD CONSTRAINT "alert_sent_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."alert_sent" ADD CONSTRAINT "alert_sent_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."alert_setting" ADD CONSTRAINT "alert_setting_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."alert_setting" ADD CONSTRAINT "alert_setting_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Same tenant predicate as 0025; the nullif() is load-bearing on a pooled connection.
ALTER TABLE "attendance"."alert_sent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."alert_sent" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."alert_sent";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."alert_sent"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "attendance"."alert_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."alert_setting" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."alert_setting";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."alert_setting"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
