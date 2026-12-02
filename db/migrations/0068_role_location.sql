-- Where a role is worked (owner ask 2026-10-05). No rows for a role means
-- every location of the business, including ones added later, so every
-- existing role stays available everywhere without a backfill. The composite
-- foreign keys keep both ends inside the row's business.
--
-- Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "public"."role_location" (
  "business_id" uuid NOT NULL,
  "role_id" uuid NOT NULL,
  "location_id" uuid NOT NULL,
  CONSTRAINT "role_location_role_id_location_id_pk" PRIMARY KEY ("role_id", "location_id")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."role_location" ADD CONSTRAINT "role_location_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."role_location" ADD CONSTRAINT "role_location_role_fk"
    FOREIGN KEY ("role_id", "business_id") REFERENCES "public"."role"("id", "business_id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."role_location" ADD CONSTRAINT "role_location_location_fk"
    FOREIGN KEY ("location_id", "business_id") REFERENCES "public"."location"("id", "business_id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "role_location_business_id_idx" ON "public"."role_location" USING btree ("business_id");
--> statement-breakpoint
ALTER TABLE "public"."role_location" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."role_location" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."role_location";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."role_location"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
