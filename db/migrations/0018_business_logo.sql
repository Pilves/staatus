CREATE TABLE IF NOT EXISTS "business_logo" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"content_type" varchar(32) NOT NULL,
	"bytes" bytea NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "business_logo" ADD CONSTRAINT "business_logo_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Tenant-scoped like every other public table except `business` and `user`
-- (ADR 0002): ENABLE + FORCE, and the one predicate. `nullif` maps both a
-- pristine connection (NULL) and a pooled one that has already served a tenant
-- ('') to NULL, so a context-less query is a clean zero-row deny instead of an
-- `invalid input syntax for type uuid` crash that depends on pool history.
ALTER TABLE "public"."business_logo" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."business_logo" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."business_logo";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."business_logo"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
