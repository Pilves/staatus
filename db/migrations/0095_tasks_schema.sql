-- M57-WP2. The Tasks module's own schema: the seven tables of
-- docs/specifications/tasks.md §3d.2 (ADR 0056). Like attendance (0025), a
-- module never joins another module's tables, and every table is tenant-scoped.
--
-- Hand-written and idempotent per ADR 0013: drizzle-kit emits neither policies
-- nor the IF NOT EXISTS guards, and the grants live in `scripts/grant-tasks.sql`,
-- applied after every `drizzle-kit migrate`. Nothing here uses the 'tasks'
-- module_name value 0094 adds: both run in one transaction.
CREATE SCHEMA IF NOT EXISTS "tasks";--> statement-breakpoint
DO $$
BEGIN
  CREATE TYPE "tasks"."event_kind" AS ENUM('comment', 'change');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  CREATE TYPE "tasks"."event_field" AS ENUM('created', 'title', 'notes', 'assignee', 'due', 'section', 'completed', 'checklist');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tasks"."project" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "project_name_ck" CHECK (char_length(trim("tasks"."project"."name")) between 1 and 120)
);
--> statement-breakpoint
-- `unique (id, project_id)` is the target of the task and recurrence keys that
-- keep a section inside the row's own project.
CREATE TABLE IF NOT EXISTS "tasks"."section" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "section_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "section_id_project_id_uq" UNIQUE("id","project_id"),
	CONSTRAINT "section_name_ck" CHECK (char_length(trim("tasks"."section"."name")) between 1 and 80),
	CONSTRAINT "section_position_ck" CHECK ("tasks"."section"."position" >= 0)
);
--> statement-breakpoint
-- `checklist_ck` uses CASE because AND does not promise to test the type before
-- the length; `weekdays <@ {1..7}` is false for an array holding a null.
CREATE TABLE IF NOT EXISTS "tasks"."recurrence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"title" text NOT NULL,
	"notes" text,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"assignee_employee_id" uuid,
	"due_time" time,
	"weekdays" smallint[] NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"paused_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurrence_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "recurrence_title_ck" CHECK (char_length(trim("tasks"."recurrence"."title")) between 1 and 200),
	CONSTRAINT "recurrence_notes_ck" CHECK (char_length("tasks"."recurrence"."notes") <= 5000),
	CONSTRAINT "recurrence_checklist_ck" CHECK (case when jsonb_typeof("tasks"."recurrence"."checklist") = 'array' then jsonb_array_length("tasks"."recurrence"."checklist") <= 50 else false end),
	CONSTRAINT "recurrence_weekdays_ck" CHECK (cardinality("tasks"."recurrence"."weekdays") between 1 and 7 and "tasks"."recurrence"."weekdays" <@ '{1,2,3,4,5,6,7}'::smallint[]),
	CONSTRAINT "recurrence_dates_ck" CHECK ("tasks"."recurrence"."ends_on" is null or "tasks"."recurrence"."ends_on" >= "tasks"."recurrence"."starts_on")
);
--> statement-breakpoint
-- `unique (recurrence_id, occurs_on)` makes a repeated or concurrent
-- recurrence scan harmless: one task per recurrence and local date.
CREATE TABLE IF NOT EXISTS "tasks"."task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"notes" text,
	"assignee_employee_id" uuid,
	"due_on" date,
	"due_time" time,
	"completed_at" timestamp with time zone,
	"completed_by_user_id" uuid,
	"recurrence_id" uuid,
	"occurs_on" date,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "task_recurrence_occurs_on_uq" UNIQUE("recurrence_id","occurs_on"),
	CONSTRAINT "task_title_ck" CHECK (char_length(trim("tasks"."task"."title")) between 1 and 200),
	CONSTRAINT "task_notes_ck" CHECK (char_length("tasks"."task"."notes") <= 5000),
	CONSTRAINT "task_position_ck" CHECK ("tasks"."task"."position" >= 0),
	CONSTRAINT "task_due_time_ck" CHECK ("tasks"."task"."due_time" is null or "tasks"."task"."due_on" is not null),
	CONSTRAINT "task_completed_ck" CHECK (("tasks"."task"."completed_at" is null) = ("tasks"."task"."completed_by_user_id" is null)),
	CONSTRAINT "task_occurrence_ck" CHECK ("tasks"."task"."recurrence_id" is null or "tasks"."task"."occurs_on" is not null)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tasks"."checklist_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"text" text NOT NULL,
	"position" integer NOT NULL,
	"done_at" timestamp with time zone,
	"done_by_user_id" uuid,
	CONSTRAINT "checklist_item_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "checklist_item_text_ck" CHECK (char_length(trim("tasks"."checklist_item"."text")) between 1 and 200),
	CONSTRAINT "checklist_item_position_ck" CHECK ("tasks"."checklist_item"."position" >= 0)
);
--> statement-breakpoint
-- Append-only. Free text only in a comment's `body`; a change carries
-- before/after values only for the structured fields, so erasure's name scrub
-- reaches every text column (§3d.2, §3d.6).
CREATE TABLE IF NOT EXISTS "tasks"."task_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"kind" "tasks"."event_kind" NOT NULL,
	"actor_user_id" uuid,
	"body" text,
	"field" "tasks"."event_field",
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_event_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "task_event_kind_ck" CHECK (("tasks"."task_event"."kind" = 'comment' and "tasks"."task_event"."body" is not null and "tasks"."task_event"."field" is null and "tasks"."task_event"."before" is null and "tasks"."task_event"."after" is null)
        or ("tasks"."task_event"."kind" = 'change' and "tasks"."task_event"."body" is null and "tasks"."task_event"."field" is not null)),
	CONSTRAINT "task_event_body_ck" CHECK (char_length(trim("tasks"."task_event"."body")) between 1 and 2000),
	CONSTRAINT "task_event_values_ck" CHECK ("tasks"."task_event"."field" in ('assignee', 'due', 'section', 'completed') or ("tasks"."task_event"."before" is null and "tasks"."task_event"."after" is null))
);
--> statement-breakpoint
-- The claim row that keeps the due digest to one per person per local day.
CREATE TABLE IF NOT EXISTS "tasks"."due_digest" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "due_digest_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "due_digest_employee_date_uq" UNIQUE("employee_id","local_date")
);
--> statement-breakpoint
-- Composite (x_id, business_id) keys wherever a tenant row is referenced:
-- foreign key validation bypasses RLS, so a single-column key would let a row
-- point at another tenant's location or employee (ADR 0003). `public.user`
-- stays single-column and `set null` — identity is global.
--
-- Assignee and section references take no action on delete: employees are
-- anonymised rather than deleted, and a section holding tasks must not take
-- them with it. A deleted recurrence nulls only `recurrence_id` on its tasks
-- (`SET NULL (column)`, PostgreSQL 15+), which keeps `business_id` and leaves
-- `occurs_on` as history. A project's own deletion still cascades to all of
-- them, because NO ACTION is checked at the end of the statement.
DO $$
BEGIN
  ALTER TABLE "tasks"."project" ADD CONSTRAINT "project_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."project" ADD CONSTRAINT "project_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."project" ADD CONSTRAINT "project_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."section" ADD CONSTRAINT "section_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."section" ADD CONSTRAINT "section_project_fk" FOREIGN KEY ("project_id","business_id") REFERENCES "tasks"."project"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."recurrence" ADD CONSTRAINT "recurrence_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."recurrence" ADD CONSTRAINT "recurrence_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."recurrence" ADD CONSTRAINT "recurrence_project_fk" FOREIGN KEY ("project_id","business_id") REFERENCES "tasks"."project"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."recurrence" ADD CONSTRAINT "recurrence_section_fk" FOREIGN KEY ("section_id","project_id") REFERENCES "tasks"."section"("id","project_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."recurrence" ADD CONSTRAINT "recurrence_assignee_fk" FOREIGN KEY ("assignee_employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_completed_by_user_id_user_id_fk" FOREIGN KEY ("completed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_project_fk" FOREIGN KEY ("project_id","business_id") REFERENCES "tasks"."project"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_section_fk" FOREIGN KEY ("section_id","project_id") REFERENCES "tasks"."section"("id","project_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_assignee_fk" FOREIGN KEY ("assignee_employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task" ADD CONSTRAINT "task_recurrence_fk" FOREIGN KEY ("recurrence_id","business_id") REFERENCES "tasks"."recurrence"("id","business_id") ON DELETE SET NULL ("recurrence_id") ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."checklist_item" ADD CONSTRAINT "checklist_item_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."checklist_item" ADD CONSTRAINT "checklist_item_done_by_user_id_user_id_fk" FOREIGN KEY ("done_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."checklist_item" ADD CONSTRAINT "checklist_item_task_fk" FOREIGN KEY ("task_id","business_id") REFERENCES "tasks"."task"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task_event" ADD CONSTRAINT "task_event_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task_event" ADD CONSTRAINT "task_event_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task_event" ADD CONSTRAINT "task_event_task_fk" FOREIGN KEY ("task_id","business_id") REFERENCES "tasks"."task"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."due_digest" ADD CONSTRAINT "due_digest_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."due_digest" ADD CONSTRAINT "due_digest_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- The hot reads (§3d.2): a section's tasks in order (section_id first, so it
-- also serves the section key's check), a project's tasks by due date for a
-- week, and an assignee's open tasks by due date.
CREATE INDEX IF NOT EXISTS "project_location_idx" ON "tasks"."project" USING btree ("business_id","location_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "section_project_idx" ON "tasks"."section" USING btree ("business_id","project_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recurrence_project_idx" ON "tasks"."recurrence" USING btree ("business_id","project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_section_idx" ON "tasks"."task" USING btree ("section_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_project_due_idx" ON "tasks"."task" USING btree ("business_id","project_id","due_on");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_assignee_open_idx" ON "tasks"."task" USING btree ("business_id","assignee_employee_id","due_on") WHERE "tasks"."task"."completed_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "checklist_item_task_idx" ON "tasks"."checklist_item" USING btree ("business_id","task_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_event_task_idx" ON "tasks"."task_event" USING btree ("business_id","task_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "due_digest_business_id_idx" ON "tasks"."due_digest" USING btree ("business_id");--> statement-breakpoint

-- Tenant isolation: ENABLE + FORCE ROW LEVEL SECURITY and the predicate every
-- module table carries (0007, 0025). The nullif() is load-bearing: on a pooled
-- connection that has already served a tenant, current_setting(..., true)
-- returns '' rather than NULL, and ''::uuid throws instead of denying.
ALTER TABLE "tasks"."project" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."project" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."project";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."project"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tasks"."section" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."section" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."section";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."section"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tasks"."recurrence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."recurrence" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."recurrence";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."recurrence"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tasks"."task" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."task" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."task";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."task"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tasks"."checklist_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."checklist_item" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."checklist_item";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."checklist_item"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tasks"."task_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."task_event" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."task_event";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."task_event"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "tasks"."due_digest" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."due_digest" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."due_digest";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."due_digest"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
