CREATE SCHEMA "scheduling";
--> statement-breakpoint
CREATE TYPE "scheduling"."availability_kind" AS ENUM('hard', 'soft');--> statement-breakpoint
CREATE TYPE "scheduling"."calendar_sync_job_status" AS ENUM('idle', 'running', 'failed');--> statement-breakpoint
CREATE TYPE "scheduling"."calendar_sync_status" AS ENUM('pending', 'synced', 'failed');--> statement-breakpoint
CREATE TYPE "scheduling"."leave_status" AS ENUM('pending', 'approved', 'declined');--> statement-breakpoint
CREATE TYPE "scheduling"."leave_type" AS ENUM('holiday', 'sick', 'unpaid', 'other');--> statement-breakpoint
CREATE TYPE "scheduling"."notification_channel" AS ENUM('in_app', 'telegram');--> statement-breakpoint
CREATE TYPE "scheduling"."notification_status" AS ENUM('sent', 'failed', 'pending_link');--> statement-breakpoint
CREATE TYPE "scheduling"."period_status" AS ENUM('idle', 'generating', 'draft', 'published');--> statement-breakpoint
CREATE TYPE "scheduling"."swap_status" AS ENUM('pending', 'approved', 'declined', 'cancelled');--> statement-breakpoint
CREATE TABLE "scheduling"."availability_exception" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"exception_date" date NOT NULL,
	"is_available" boolean DEFAULT false NOT NULL,
	"start_time" time,
	"end_time" time,
	"kind" "scheduling"."availability_kind" DEFAULT 'hard' NOT NULL,
	"leave_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduling"."availability_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"kind" "scheduling"."availability_kind" DEFAULT 'hard' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_template_weekday_ck" CHECK ("scheduling"."availability_template"."weekday" between 1 and 7)
);
--> statement-breakpoint
CREATE TABLE "scheduling"."calendar_sync" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"gcal_calendar_id" text NOT NULL,
	"gcal_event_id" text,
	"sync_status" "scheduling"."calendar_sync_status" DEFAULT 'pending' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduling"."calendar_sync_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"sync_status" "scheduling"."calendar_sync_job_status" DEFAULT 'idle' NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scheduling"."certification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certification_id_business_id_uq" UNIQUE("id","business_id")
);
--> statement-breakpoint
CREATE TABLE "scheduling"."employee_certification" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"certification_id" uuid NOT NULL,
	"issued_date" date NOT NULL,
	CONSTRAINT "employee_certification_employee_id_certification_id_pk" PRIMARY KEY("employee_id","certification_id")
);
--> statement-breakpoint
CREATE TABLE "scheduling"."gdpr_erasure_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fulfilled_at" timestamp with time zone,
	"requested_by_user_id" uuid
);
--> statement-breakpoint
CREATE TABLE "scheduling"."leave_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"type" "scheduling"."leave_type" NOT NULL,
	"status" "scheduling"."leave_status" DEFAULT 'pending' NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"start_time" time,
	"end_time" time,
	"note" text,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_request_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "leave_request_dates_ck" CHECK ("scheduling"."leave_request"."end_date" >= "scheduling"."leave_request"."start_date")
);
--> statement-breakpoint
CREATE TABLE "scheduling"."notification_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"event_type" varchar(100) NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"channel" "scheduling"."notification_channel" NOT NULL,
	"status" "scheduling"."notification_status" NOT NULL,
	"sent_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduling"."schedule_period" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" "scheduling"."period_status" DEFAULT 'idle' NOT NULL,
	"previous_version_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"generated_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedule_period_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "schedule_period_dates_ck" CHECK ("scheduling"."schedule_period"."end_date" >= "scheduling"."schedule_period"."start_date")
);
--> statement-breakpoint
CREATE TABLE "scheduling"."shift" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"time_range" "tstzrange" NOT NULL,
	"is_manual_override" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_id_business_id_uq" UNIQUE("id","business_id")
);
--> statement-breakpoint
CREATE TABLE "scheduling"."shift_assignment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduling"."shift_swap_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"requested_by_employee_id" uuid NOT NULL,
	"target_employee_id" uuid,
	"target_shift_id" uuid,
	"status" "scheduling"."swap_status" DEFAULT 'pending' NOT NULL,
	"note" text,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduling"."staffing_target" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"headcount" integer NOT NULL,
	"effective_from" date,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staffing_target_weekday_ck" CHECK ("scheduling"."staffing_target"."weekday" between 1 and 7),
	CONSTRAINT "staffing_target_headcount_ck" CHECK ("scheduling"."staffing_target"."headcount" > 0),
	CONSTRAINT "staffing_target_dates_ck" CHECK ("scheduling"."staffing_target"."effective_to" >= "scheduling"."staffing_target"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "business" ADD COLUMN "jurisdiction" varchar(8) DEFAULT 'ET' NOT NULL;--> statement-breakpoint
-- Hoisted above the scheduling foreign keys: drizzle-kit emits these unique
-- constraints last, but the composite (id, business_id) keys must exist
-- before anything references them.
ALTER TABLE "employee" ADD CONSTRAINT "employee_id_business_id_uq" UNIQUE("id","business_id");--> statement-breakpoint
ALTER TABLE "location" ADD CONSTRAINT "location_id_business_id_uq" UNIQUE("id","business_id");--> statement-breakpoint
ALTER TABLE "role" ADD CONSTRAINT "role_id_business_id_uq" UNIQUE("id","business_id");--> statement-breakpoint
ALTER TABLE "scheduling"."availability_exception" ADD CONSTRAINT "availability_exception_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_exception" ADD CONSTRAINT "availability_exception_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_exception" ADD CONSTRAINT "availability_exception_leave_request_fk" FOREIGN KEY ("leave_request_id","business_id") REFERENCES "scheduling"."leave_request"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_template" ADD CONSTRAINT "availability_template_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_template" ADD CONSTRAINT "availability_template_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync" ADD CONSTRAINT "calendar_sync_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync" ADD CONSTRAINT "calendar_sync_shift_fk" FOREIGN KEY ("shift_id","business_id") REFERENCES "scheduling"."shift"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync_job" ADD CONSTRAINT "calendar_sync_job_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync_job" ADD CONSTRAINT "calendar_sync_job_period_fk" FOREIGN KEY ("period_id","business_id") REFERENCES "scheduling"."schedule_period"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."certification" ADD CONSTRAINT "certification_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_certification" ADD CONSTRAINT "employee_certification_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_certification" ADD CONSTRAINT "employee_certification_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_certification" ADD CONSTRAINT "employee_certification_certification_fk" FOREIGN KEY ("certification_id","business_id") REFERENCES "scheduling"."certification"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests" ADD CONSTRAINT "gdpr_erasure_requests_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests" ADD CONSTRAINT "gdpr_erasure_requests_requested_by_user_id_user_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests" ADD CONSTRAINT "gdpr_erasure_requests_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."leave_request" ADD CONSTRAINT "leave_request_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."leave_request" ADD CONSTRAINT "leave_request_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."leave_request" ADD CONSTRAINT "leave_request_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."notification_log" ADD CONSTRAINT "notification_log_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."notification_log" ADD CONSTRAINT "notification_log_recipient_user_id_user_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."schedule_period" ADD CONSTRAINT "schedule_period_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."schedule_period" ADD CONSTRAINT "schedule_period_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."schedule_period" ADD CONSTRAINT "schedule_period_previous_version_fk" FOREIGN KEY ("previous_version_id","business_id") REFERENCES "scheduling"."schedule_period"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_period_fk" FOREIGN KEY ("period_id","business_id") REFERENCES "scheduling"."schedule_period"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_role_fk" FOREIGN KEY ("role_id","business_id") REFERENCES "public"."role"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment" ADD CONSTRAINT "shift_assignment_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment" ADD CONSTRAINT "shift_assignment_shift_fk" FOREIGN KEY ("shift_id","business_id") REFERENCES "scheduling"."shift"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment" ADD CONSTRAINT "shift_assignment_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ADD CONSTRAINT "shift_swap_request_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ADD CONSTRAINT "shift_swap_request_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ADD CONSTRAINT "shift_swap_request_shift_fk" FOREIGN KEY ("shift_id","business_id") REFERENCES "scheduling"."shift"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ADD CONSTRAINT "shift_swap_request_target_shift_fk" FOREIGN KEY ("target_shift_id","business_id") REFERENCES "scheduling"."shift"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ADD CONSTRAINT "shift_swap_request_requested_by_fk" FOREIGN KEY ("requested_by_employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ADD CONSTRAINT "shift_swap_request_target_employee_fk" FOREIGN KEY ("target_employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."staffing_target" ADD CONSTRAINT "staffing_target_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."staffing_target" ADD CONSTRAINT "staffing_target_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."staffing_target" ADD CONSTRAINT "staffing_target_role_fk" FOREIGN KEY ("role_id","business_id") REFERENCES "public"."role"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "availability_exception_business_id_idx" ON "scheduling"."availability_exception" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "availability_exception_employee_id_idx" ON "scheduling"."availability_exception" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "availability_exception_leave_request_id_idx" ON "scheduling"."availability_exception" USING btree ("leave_request_id");--> statement-breakpoint
CREATE INDEX "availability_template_business_id_idx" ON "scheduling"."availability_template" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "availability_template_employee_id_idx" ON "scheduling"."availability_template" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "calendar_sync_business_id_idx" ON "scheduling"."calendar_sync" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_sync_shift_id_uq" ON "scheduling"."calendar_sync" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "calendar_sync_job_business_id_idx" ON "scheduling"."calendar_sync_job" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_sync_job_period_id_uq" ON "scheduling"."calendar_sync_job" USING btree ("period_id");--> statement-breakpoint
CREATE INDEX "certification_business_id_idx" ON "scheduling"."certification" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "certification_business_id_name_uq" ON "scheduling"."certification" USING btree ("business_id","name");--> statement-breakpoint
CREATE INDEX "employee_certification_business_id_idx" ON "scheduling"."employee_certification" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "gdpr_erasure_requests_business_id_idx" ON "scheduling"."gdpr_erasure_requests" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "gdpr_erasure_requests_employee_id_idx" ON "scheduling"."gdpr_erasure_requests" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "leave_request_business_id_idx" ON "scheduling"."leave_request" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "leave_request_employee_id_idx" ON "scheduling"."leave_request" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "notification_log_business_id_idx" ON "scheduling"."notification_log" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "notification_log_recipient_user_id_idx" ON "scheduling"."notification_log" USING btree ("recipient_user_id");--> statement-breakpoint
CREATE INDEX "schedule_period_business_id_idx" ON "scheduling"."schedule_period" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "schedule_period_location_id_idx" ON "scheduling"."schedule_period" USING btree ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_period_lock_target_uq" ON "scheduling"."schedule_period" USING btree ("business_id","location_id","start_date","end_date","version");--> statement-breakpoint
CREATE INDEX "shift_business_id_idx" ON "scheduling"."shift" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "shift_period_id_idx" ON "scheduling"."shift" USING btree ("period_id");--> statement-breakpoint
CREATE INDEX "shift_time_range_idx" ON "scheduling"."shift" USING gist ("time_range");--> statement-breakpoint
CREATE INDEX "shift_assignment_business_id_idx" ON "scheduling"."shift_assignment" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "shift_assignment_employee_id_idx" ON "scheduling"."shift_assignment" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shift_assignment_shift_id_uq" ON "scheduling"."shift_assignment" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "shift_swap_request_business_id_idx" ON "scheduling"."shift_swap_request" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "shift_swap_request_shift_id_idx" ON "scheduling"."shift_swap_request" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "staffing_target_business_id_idx" ON "scheduling"."staffing_target" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "staffing_target_location_id_idx" ON "scheduling"."staffing_target" USING btree ("location_id");--> statement-breakpoint

--> statement-breakpoint
-- Tenant isolation. drizzle-kit does not emit policies, so every scheduling
-- table gets ENABLE + FORCE ROW LEVEL SECURITY and the same predicate as the
-- public tenant tables, appended by hand (see 0005 and HANDOFF "RLS").
-- The nullif() is load-bearing: on a pooled connection that has already served
-- a tenant, current_setting(..., true) returns '' rather than NULL, and
-- ''::uuid throws instead of denying.
ALTER TABLE "scheduling"."availability_exception" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_exception" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."availability_exception"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."availability_template" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."availability_template" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."availability_template"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."calendar_sync"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_sync_job" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."calendar_sync_job"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."certification" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."certification" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."certification"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."employee_certification" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_certification" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."employee_certification"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."gdpr_erasure_requests"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."leave_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."leave_request" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."leave_request"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."notification_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."notification_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."notification_log"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."schedule_period" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."schedule_period" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."schedule_period"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."shift" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."shift" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."shift"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."shift_assignment"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."shift_swap_request"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scheduling"."staffing_target" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."staffing_target" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."staffing_target"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
