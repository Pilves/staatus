-- M33-WP2. The demo request becomes an account request: who is asking, a
-- phone, the web address they want, and what the platform admin did with it.
-- Existing rows become 'new' and keep null contact fields. `business_id` is
-- set on approval and cleared if that business is ever deleted. The table keeps
-- its name; it is platform data outside tenant RLS like before, and rows are
-- deleted after 12 months by the retention scan.
--
-- Hand-written and idempotent per ADR 0013.
ALTER TABLE "public"."demo_request" ADD COLUMN IF NOT EXISTS "contact_name" varchar(200);--> statement-breakpoint
ALTER TABLE "public"."demo_request" ADD COLUMN IF NOT EXISTS "phone" varchar(40);--> statement-breakpoint
ALTER TABLE "public"."demo_request" ADD COLUMN IF NOT EXISTS "desired_subdomain" varchar(63);--> statement-breakpoint
ALTER TABLE "public"."demo_request" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "public"."demo_request" ADD COLUMN IF NOT EXISTS "handled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "public"."demo_request" ADD COLUMN IF NOT EXISTS "business_id" uuid;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."demo_request" ADD CONSTRAINT "demo_request_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."demo_request" ADD CONSTRAINT "demo_request_status_ck" CHECK ("demo_request"."status" in ('new', 'approved', 'declined'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
