-- M45-WP3. Internal notes do not create schedule drafts. Idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."calendar_day_note" (
  "id" uuid NOT NULL,
  "business_id" uuid NOT NULL CONSTRAINT "calendar_day_note_business_id_business_id_fk" REFERENCES "public"."business"("id") ON DELETE CASCADE,
  "location_id" uuid NOT NULL,
  "date" date NOT NULL,
  "body" text NOT NULL,
  "author_user_id" uuid CONSTRAINT "calendar_day_note_author_user_id_user_id_fk" REFERENCES "public"."user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "calendar_day_note_business_id_id_pk" PRIMARY KEY ("business_id", "id"),
  CONSTRAINT "calendar_day_note_location_fk" FOREIGN KEY ("location_id", "business_id") REFERENCES "public"."location"("id", "business_id") ON DELETE CASCADE,
  CONSTRAINT "calendar_day_note_body_ck" CHECK (char_length(trim("body")) between 1 and 2000)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_day_note_day_idx" ON "scheduling"."calendar_day_note" ("business_id", "location_id", "date");
--> statement-breakpoint
ALTER TABLE "scheduling"."calendar_day_note" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scheduling"."calendar_day_note" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  CREATE POLICY tenant_isolation ON "scheduling"."calendar_day_note"
    USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
