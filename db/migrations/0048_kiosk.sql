-- M29-WP5. Kiosk clock-in: a tablet at the door becomes a device of one
-- location, identified by the sha256 digest of a long-lived random token it
-- holds in an httpOnly cookie, and an employee identifies themself on it with
-- a short PIN whose hash lives on the shared employee row.
--
-- Hand-written and idempotent per ADR 0013. Numbered 0048 because the roadmap
-- reserves 0045/0046 for M28 and 0047 for M29-WP1, in flight at the time of
-- writing; the journal allows gaps and `when` is what production orders by.
CREATE TABLE IF NOT EXISTS "attendance"."kiosk_device" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "kiosk_device_token_hash_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
-- Composite (location_id, business_id) key like every attendance reference
-- to a tenant row (ADR 0003); `public.user` stays single-column.
DO $$
BEGIN
  ALTER TABLE "attendance"."kiosk_device" ADD CONSTRAINT "kiosk_device_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."kiosk_device" ADD CONSTRAINT "kiosk_device_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."kiosk_device" ADD CONSTRAINT "kiosk_device_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kiosk_device_business_id_idx" ON "attendance"."kiosk_device" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kiosk_device_location_idx" ON "attendance"."kiosk_device" USING btree ("business_id","location_id");--> statement-breakpoint
-- Same tenant predicate as 0025; the nullif() is load-bearing on a pooled connection.
ALTER TABLE "attendance"."kiosk_device" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."kiosk_device" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."kiosk_device";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."kiosk_device"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
-- The PIN's hash only; never the PIN. Null means the person cannot use a kiosk yet.
ALTER TABLE "public"."employee" ADD COLUMN IF NOT EXISTS "kiosk_pin_hash" text;
