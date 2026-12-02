ALTER TYPE scheduling.notification_channel ADD VALUE IF NOT EXISTS 'push';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduling"."push_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_success_at" timestamp with time zone,
	CONSTRAINT "push_subscription_business_id_endpoint_uq" UNIQUE("business_id","endpoint")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."push_subscription" ADD CONSTRAINT "push_subscription_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."push_subscription" ADD CONSTRAINT "push_subscription_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_subscription_business_id_user_id_idx" ON "scheduling"."push_subscription" USING btree ("business_id","user_id");
--> statement-breakpoint
ALTER TABLE scheduling.push_subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.push_subscription FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.push_subscription;
CREATE POLICY tenant_isolation ON scheduling.push_subscription
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name='notification-push') THEN
  PERFORM pgboss.create_queue('notification-push', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
 END IF;
END $$;
