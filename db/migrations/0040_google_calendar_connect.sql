CREATE TABLE IF NOT EXISTS "scheduling"."google_calendar_connection" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"google_sub" text NOT NULL,
	"google_email" text NOT NULL,
	"refresh_token_encrypted" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"connected_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_calendar_connection_status_ck" CHECK ("scheduling"."google_calendar_connection"."status" in ('connected', 'reconnect_required', 'disconnected'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduling"."google_calendar_location" (
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"calendar_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_calendar_location_business_id_location_id_pk" PRIMARY KEY("business_id","location_id"),
	CONSTRAINT "google_calendar_location_calendar_uq" UNIQUE("business_id","calendar_id"),
	CONSTRAINT "google_calendar_location_status_ck" CHECK ("scheduling"."google_calendar_location"."status" in ('queued', 'creating', 'ready', 'failed', 'uncertain'))
);
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."google_calendar_connection" ADD CONSTRAINT "google_calendar_connection_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."google_calendar_connection" ADD CONSTRAINT "google_calendar_connection_connected_by_user_id_user_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."google_calendar_location" ADD CONSTRAINT "google_calendar_location_business_id_google_calendar_connection_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "scheduling"."google_calendar_connection"("business_id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "scheduling"."google_calendar_location" ADD CONSTRAINT "google_calendar_location_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE scheduling.google_calendar_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.google_calendar_connection FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.google_calendar_connection;
CREATE POLICY tenant_isolation ON scheduling.google_calendar_connection
 USING (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid);

--> statement-breakpoint
ALTER TABLE scheduling.google_calendar_location ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.google_calendar_location FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.google_calendar_location;
CREATE POLICY tenant_isolation ON scheduling.google_calendar_location
 USING (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id',true),'')::uuid);

--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name='scheduling-calendar-provision') THEN
  PERFORM pgboss.create_queue('scheduling-calendar-provision', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
 END IF;
END $$;
