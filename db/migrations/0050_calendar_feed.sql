-- M32-WP3, ADR 0031. A private .ics feed per employee: one row per link the
-- person minted (at most five), found by the sha256 of its token. The token
-- itself is never stored.
--
-- Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."calendar_feed" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_fetched_at" timestamp with time zone,
	CONSTRAINT "calendar_feed_token_hash_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."calendar_feed" ADD CONSTRAINT "calendar_feed_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."calendar_feed" ADD CONSTRAINT "calendar_feed_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_feed_business_id_employee_id_idx" ON "scheduling"."calendar_feed" USING btree ("business_id","employee_id");
--> statement-breakpoint
ALTER TABLE scheduling.calendar_feed ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.calendar_feed FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.calendar_feed;
CREATE POLICY tenant_isolation ON scheduling.calendar_feed
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
