-- Employee invitation and registration (M6-WP1, §3.6/§3.8).
--
-- An employee record was scheduling data only: nothing wrote `employee.user_id`
-- or a `membership` row, so nobody but the owner could sign in. This table is
-- the invitation an owner or location manager issues; accepting it creates or
-- attaches the login identity.
--
-- Mirrors `public.owner_invitation` (`0003`): the delivery job mints the token
-- and stores only its digest, so a row created in an environment with no SMTP
-- carries no usable token. Unlike the owner's it is retained once spent —
-- `accepted_at` / `revoked_at` are the state, and the retention sweep deletes
-- the dead rows (§2.5).
--
-- Additive and idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "scheduling"."employee_invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"email" varchar(320) NOT NULL,
	"token_hash" varchar(64),
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "employee_invitation_token_hash_unique" UNIQUE("token_hash")
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "scheduling"."employee_invitation"
    ADD CONSTRAINT "employee_invitation_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "scheduling"."employee_invitation"
    ADD CONSTRAINT "employee_invitation_created_by_user_id_user_id_fk"
    FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Composite, like every reference to a tenant-scoped row: foreign key
-- validation bypasses RLS, so a single-column reference would let an
-- invitation point at another tenant's employee (db/schema/scheduling.ts).
DO $$
BEGIN
  ALTER TABLE "scheduling"."employee_invitation"
    ADD CONSTRAINT "employee_invitation_employee_fk"
    FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_invitation_business_id_idx" ON "scheduling"."employee_invitation" USING btree ("business_id");--> statement-breakpoint
-- One LIVE invitation per employee: re-inviting replaces the pending row, and a
-- spent row (accepted or revoked) stays as history beside the next one.
CREATE UNIQUE INDEX IF NOT EXISTS "employee_invitation_pending_uq" ON "scheduling"."employee_invitation" USING btree ("business_id","employee_id") WHERE accepted_at is null and revoked_at is null;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_invitation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."employee_invitation" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "scheduling"."employee_invitation";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."employee_invitation"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint

-- pg-boss 12.33.0, schema 42; queue creation belongs to migrations, never the
-- runtime worker. Guarded rather than called bare (`0006`, `0011`) so the
-- statement stays idempotent if it is ever re-applied.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name = 'auth-employee-invitation') THEN
    PERFORM pgboss.create_queue('auth-employee-invitation', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
  END IF;
END $$;
