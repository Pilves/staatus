-- M56-WP4. Clock reminders: one row per "you forgot to clock in / out" sent,
-- so a rerun, a worker restart or a second worker never sends it again
-- (ADR 0057). A shift is named by its holder and the scheduled instant the
-- reminder is about, not by its id: ids do not survive a next version.
--
-- Hand-written and idempotent per ADR 0013. Composite (employee_id,
-- business_id) reference like every attendance table (ADR 0003). The primary
-- key leads with business_id, so it is also the tenant index.
DO $$
BEGIN
  CREATE TYPE "attendance"."clock_reminder_kind" AS ENUM('clock_in', 'clock_out');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."clock_reminder" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" "attendance"."clock_reminder_kind" NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clock_reminder_pk" PRIMARY KEY("business_id","employee_id","kind","scheduled_at")
);
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."clock_reminder" ADD CONSTRAINT "clock_reminder_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."clock_reminder" ADD CONSTRAINT "clock_reminder_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Same tenant predicate as 0025; the nullif() is load-bearing on a pooled connection.
ALTER TABLE "attendance"."clock_reminder" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."clock_reminder" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."clock_reminder";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."clock_reminder"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
