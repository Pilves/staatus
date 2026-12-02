-- M34-WP3. One bounded portrait per employee; private delivery, ADR 0043.
CREATE TABLE IF NOT EXISTS "public"."employee_photo" (
  "business_id" uuid NOT NULL,
  "employee_id" uuid NOT NULL,
  "content_type" varchar(32) NOT NULL,
  "bytes" bytea NOT NULL,
  "sha256" varchar(64) NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "employee_photo_business_id_employee_id_pk" PRIMARY KEY ("business_id", "employee_id")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee_photo" ADD CONSTRAINT "employee_photo_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee_photo" ADD CONSTRAINT "employee_photo_employee_tenant_fk"
    FOREIGN KEY ("employee_id", "business_id") REFERENCES "public"."employee"("id", "business_id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee_photo" ADD CONSTRAINT "employee_photo_size_ck" CHECK (octet_length("bytes") between 1 and 524288);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee_photo" ADD CONSTRAINT "employee_photo_type_ck" CHECK ("content_type" = 'image/png');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee_photo" ADD CONSTRAINT "employee_photo_sha256_ck" CHECK ("sha256" ~ '^[0-9a-f]{64}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "public"."employee_photo" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "public"."employee_photo" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."employee_photo";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."employee_photo"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
