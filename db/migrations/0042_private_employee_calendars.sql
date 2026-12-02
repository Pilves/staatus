CREATE TABLE IF NOT EXISTS "scheduling"."employee_calendar_event" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"event_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	CONSTRAINT "employee_calendar_event_business_id_employee_id_slot_pk" PRIMARY KEY("business_id","employee_id","slot")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduling"."google_calendar_employee" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"calendar_id" text,
	"granted_email" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"sync_status" text DEFAULT 'idle' NOT NULL,
	"started_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_calendar_employee_business_id_employee_id_pk" PRIMARY KEY("business_id","employee_id"),
	CONSTRAINT "google_calendar_employee_calendar_uq" UNIQUE("business_id","calendar_id"),
	CONSTRAINT "google_calendar_employee_status_ck" CHECK ("scheduling"."google_calendar_employee"."status" in ('queued','creating','ready','failed','uncertain')),
	CONSTRAINT "google_calendar_employee_sync_ck" CHECK ("scheduling"."google_calendar_employee"."sync_status" in ('idle','running','failed'))
);
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."employee_calendar_event" ADD CONSTRAINT "employee_calendar_event_calendar_fk" FOREIGN KEY ("business_id","employee_id") REFERENCES "scheduling"."google_calendar_employee"("business_id","employee_id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."google_calendar_employee" ADD CONSTRAINT "google_calendar_employee_business_id_google_calendar_connection_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "scheduling"."google_calendar_connection"("business_id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."google_calendar_employee" ADD CONSTRAINT "google_calendar_employee_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE scheduling.google_calendar_employee ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.google_calendar_employee FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.google_calendar_employee;
CREATE POLICY tenant_isolation ON scheduling.google_calendar_employee
 USING (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid);

--> statement-breakpoint
ALTER TABLE scheduling.employee_calendar_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.employee_calendar_event FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.employee_calendar_event;
CREATE POLICY tenant_isolation ON scheduling.employee_calendar_event
 USING (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid);

--> statement-breakpoint
DO $$ DECLARE tenant uuid; subject uuid; period uuid; BEGIN
 FOR tenant IN SELECT id FROM public.business LOOP
  PERFORM set_config('app.current_business_id', tenant::text, true);
  FOR subject IN SELECT id FROM public.employee WHERE business_id=tenant AND calendar_mode='own' AND erased_at IS NULL LOOP
   INSERT INTO pgboss.job (name,data,retry_limit,retry_delay,retry_backoff,retry_delay_max,expire_seconds,keep_until,deletion_seconds,policy)
    SELECT name,jsonb_build_object('businessId',tenant,'employeeId',subject),retry_limit,retry_delay,retry_backoff,retry_delay_max,expire_seconds,
     clock_timestamp()+retention_seconds*interval '1 second',deletion_seconds,policy FROM pgboss.queue
    WHERE name='scheduling-calendar-access' AND policy='standard' AND NOT partition AND NOT notify;
  END LOOP;
  UPDATE scheduling.calendar_sync SET sync_status='pending' WHERE business_id=tenant;
  FOR period IN SELECT id FROM scheduling.schedule_period WHERE business_id=tenant AND status='published' LOOP
   INSERT INTO pgboss.job (name,data,retry_limit,retry_delay,retry_backoff,retry_delay_max,expire_seconds,keep_until,deletion_seconds,policy)
    SELECT name,jsonb_build_object('businessId',tenant,'periodId',period),retry_limit,retry_delay,retry_backoff,retry_delay_max,expire_seconds,
     clock_timestamp()+retention_seconds*interval '1 second',deletion_seconds,policy FROM pgboss.queue
    WHERE name='scheduling-calendar-sync' AND policy='standard' AND NOT partition AND NOT notify;
  END LOOP;
 END LOOP;
END $$;
