-- M55-WP26 (ADR 0052). A platform admin's pending change of an owner's login
-- email, confirmed from the new address with the account's password.
--
-- Mirrors `owner_invitation` (`0005`): tenant-scoped under forced RLS, and the
-- delivery job mints the token and stores only its digest, so a row created
-- where no mail is sent carries no usable token. `user_id` is unique across
-- tenants: an account has at most one live link, whichever business it came
-- from. Confirming deletes the row, and so does the fifth wrong password
-- (`failed_attempts`). The composite foreign key keeps the subject a member of
-- that business; losing the membership deletes the change.
--
-- Additive and idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "owner_email_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"email" varchar(320) NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token_hash" varchar(64),
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "owner_email_change_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "owner_email_change_token_hash_unique" UNIQUE("token_hash")
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "owner_email_change" ADD CONSTRAINT "owner_email_change_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "owner_email_change" ADD CONSTRAINT "owner_email_change_requested_by_user_id_user_id_fk"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Composite, like every reference to a tenant-scoped row: foreign key
-- validation bypasses RLS, so a single-column reference would let a change name
-- an account that is not a member of the business it is stored under.
DO $$
BEGIN
  ALTER TABLE "owner_email_change" ADD CONSTRAINT "owner_email_change_membership_fk"
    FOREIGN KEY ("user_id","business_id") REFERENCES "public"."membership"("user_id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "owner_email_change_business_id_idx" ON "owner_email_change" USING btree ("business_id");--> statement-breakpoint
ALTER TABLE "public"."owner_email_change" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."owner_email_change" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."owner_email_change";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."owner_email_change"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint

-- pg-boss 12.33.0, schema 42; queue creation belongs to migrations, never the
-- runtime worker. One queue carries both mails: the confirmation link to the
-- new address and the notice to the old one.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name = 'auth-email-change') THEN
    PERFORM pgboss.create_queue('auth-email-change', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
  END IF;
END $$;
