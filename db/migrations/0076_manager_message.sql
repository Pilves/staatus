-- M46-WP3. Message the team: one row per manager message, delivered by the
-- `manager-message` queue. Idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."manager_message" (
  "id" uuid NOT NULL,
  "business_id" uuid NOT NULL CONSTRAINT "manager_message_business_id_business_id_fk" REFERENCES "public"."business"("id") ON DELETE CASCADE,
  "author_user_id" uuid CONSTRAINT "manager_message_author_user_id_user_id_fk" REFERENCES "public"."user"("id") ON DELETE SET NULL,
  "audience" jsonb NOT NULL,
  "text" text NOT NULL,
  "send_at" timestamp with time zone NOT NULL,
  "sent_at" timestamp with time zone,
  "cancelled_at" timestamp with time zone,
  "recipient_count" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "manager_message_business_id_id_pk" PRIMARY KEY ("business_id", "id"),
  CONSTRAINT "manager_message_text_ck" CHECK (char_length(trim("text")) between 1 and 500)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "manager_message_send_at_idx" ON "scheduling"."manager_message" ("business_id", "send_at");
--> statement-breakpoint
ALTER TABLE "scheduling"."manager_message" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scheduling"."manager_message" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  CREATE POLICY tenant_isolation ON "scheduling"."manager_message"
    USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
    WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name='manager-message') THEN
  PERFORM pgboss.create_queue('manager-message', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":2592000,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
 END IF;
END $$;
