-- M57-WP19. Files on a task and in its comments (docs/specifications/tasks.md
-- §3d.8, ADR 0065): images re-encoded as WebP and PDFs as uploaded, bounded,
-- in Postgres like the logo and portraits (ADRs 0012, 0043). A removed or
-- erased file keeps its row as a tombstone without bytes.
--
-- Hand-written and idempotent per ADR 0013; the grants come from
-- `scripts/grant-tasks.sql`, whose default privileges already cover a new
-- tasks table. All pending migrations run in one transaction, and a value
-- added to an enum cannot be used before that transaction commits, so the new
-- 'attachment' event field is added last and `task_event_values_ck` compares
-- the field as text.
CREATE TABLE IF NOT EXISTS "tasks"."attachment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"event_id" uuid,
	"uploaded_by_user_id" uuid,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"name" text,
	"byte_size" integer NOT NULL,
	"sha256" text,
	"bytes" "bytea",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "attachment_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "attachment_kind_ck" CHECK (("tasks"."attachment"."kind" = 'image' and "tasks"."attachment"."content_type" = 'image/webp' and "tasks"."attachment"."byte_size" between 1 and 1048576)
        or ("tasks"."attachment"."kind" = 'pdf' and "tasks"."attachment"."content_type" = 'application/pdf' and "tasks"."attachment"."byte_size" between 1 and 5242880)),
	CONSTRAINT "attachment_bytes_ck" CHECK (case when "tasks"."attachment"."removed_at" is null
        then "tasks"."attachment"."bytes" is not null and octet_length("tasks"."attachment"."bytes") = "tasks"."attachment"."byte_size" and "tasks"."attachment"."sha256" ~ '^[0-9a-f]{64}$' and "tasks"."attachment"."name" is not null
        else "tasks"."attachment"."bytes" is null and "tasks"."attachment"."sha256" is null end),
	CONSTRAINT "attachment_name_ck" CHECK (char_length(trim("tasks"."attachment"."name")) between 1 and 120)
);
--> statement-breakpoint
-- The target of the comment key below: a comment's file stays on that comment's task.
DO $$
BEGIN
  ALTER TABLE "tasks"."task_event" ADD CONSTRAINT "task_event_id_task_id_uq" UNIQUE("id","task_id");
EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."attachment" ADD CONSTRAINT "attachment_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."attachment" ADD CONSTRAINT "attachment_uploaded_by_user_id_user_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."attachment" ADD CONSTRAINT "attachment_task_fk" FOREIGN KEY ("task_id","business_id") REFERENCES "tasks"."task"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."attachment" ADD CONSTRAINT "attachment_event_fk" FOREIGN KEY ("event_id","task_id") REFERENCES "tasks"."task_event"("id","task_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachment_task_idx" ON "tasks"."attachment" USING btree ("business_id","task_id");--> statement-breakpoint
-- An attachment change carries the file's id before or after, like an assignee.
ALTER TABLE "tasks"."task_event" DROP CONSTRAINT IF EXISTS "task_event_values_ck";--> statement-breakpoint
ALTER TABLE "tasks"."task_event" ADD CONSTRAINT "task_event_values_ck" CHECK ("tasks"."task_event"."field"::text in ('assignee', 'due', 'section', 'completed', 'attachment') or ("tasks"."task_event"."before" is null and "tasks"."task_event"."after" is null));--> statement-breakpoint
-- Tenant isolation, the predicate every module table carries (0095).
ALTER TABLE "tasks"."attachment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tasks"."attachment" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "tasks"."attachment";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tasks"."attachment"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TYPE "tasks"."event_field" ADD VALUE IF NOT EXISTS 'attachment';
