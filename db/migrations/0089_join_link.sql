-- M56-WP15 (ADR 0060). Invite by link: an owner turns on one join link per
-- business; whoever opens it can ask to join, and the owner approves each
-- request, placing the person, or declines it.
--
-- `join_link` keeps only the SHA-256 digest of the link's token, one row per
-- business: a reset overwrites the digest, so the old link stops working at
-- the moment the reset commits, and turning the link off deletes the row.
--
-- `join_request` is a request, not a person: no `employee`, `membership` or
-- `user` row exists until the owner approves it, which is what keeps someone
-- waiting out of every tenant read (schedule, generator, notifications,
-- kiosk, People). Approving creates the employee and mails the ordinary
-- employee invitation, then deletes the row; declining deletes it; the
-- retention scan deletes one nobody handled within 30 days. One request per
-- address per business.
--
-- Both are tenant-scoped under forced RLS like every tenant table. Additive and
-- idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "join_link" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "join_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"email" varchar(320) NOT NULL,
	"locale" varchar(2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "join_request_business_id_email_unique" UNIQUE("business_id","email")
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "join_link" ADD CONSTRAINT "join_link_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "join_request" ADD CONSTRAINT "join_request_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "public"."join_link" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."join_link" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."join_link";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."join_link"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "public"."join_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."join_request" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."join_request";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."join_request"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
