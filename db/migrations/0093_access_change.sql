-- M55-WP9b. Every change of someone's access to a business: their role and
-- managed locations before and after, who made it and when.
--
-- Append-only: scripts/grant-public.sql leaves the app role INSERT and SELECT
-- on it and nothing else, after every migration. The business cascade runs as
-- the owner and is unaffected.
--
-- The subject is the person record, or the login for someone with none
-- (M55-WP25), never both: erasure severs one from the other (§2.5), and a row
-- holding both would tie the anonymised record back to the account. A person
-- changing their own access leaves `changed_by_user_id` null for the same
-- reason. The rows hold ids, not names, so erasure has nothing here to rewrite.
-- `changed_at` is the moment of the write, not the transaction's start, so
-- changes to one person, which queue on their row lock, read in applied order.
--
-- Additive and idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "access_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid,
	"user_id" uuid,
	"changed_by_user_id" uuid,
	"previous_role" "access_role" NOT NULL,
	"role" "access_role",
	"previous_location_ids" uuid[] NOT NULL,
	"location_ids" uuid[] NOT NULL,
	"changed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "access_change_subject_ck" CHECK (("access_change"."employee_id" is null) <> ("access_change"."user_id" is null))
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "access_change" ADD CONSTRAINT "access_change_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "access_change" ADD CONSTRAINT "access_change_user_id_user_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- No cascade from the author: deleting an account would take records about
-- other people with it.
DO $$
BEGIN
  ALTER TABLE "access_change" ADD CONSTRAINT "access_change_changed_by_user_id_user_id_fk"
    FOREIGN KEY ("changed_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Composite, like every reference to a tenant-scoped row (ADR 0003): foreign
-- key validation bypasses RLS. Erasure keeps the employee row and nothing in
-- the product deletes one, so the cascade, like every other one onto
-- `employee`, only follows a hard delete made outside it.
DO $$
BEGIN
  ALTER TABLE "access_change" ADD CONSTRAINT "access_change_employee_fk"
    FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Leads with business_id, so it is also the tenant index.
CREATE INDEX IF NOT EXISTS "access_change_employee_idx" ON "access_change" USING btree ("business_id","employee_id");--> statement-breakpoint
ALTER TABLE "public"."access_change" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."access_change" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."access_change";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."access_change"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
