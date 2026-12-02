-- One-click workplace switch (ADR 0005: one user, several businesses).
--
-- The session cookie is host-only (`__Host-olek_session`), so being signed in
-- on one tenant's subdomain signs nobody in on another's. Two pieces let a
-- person move between the businesses they belong to without a password:
--
-- 1. `membership_self_read`: a SELECT-only policy that lets a transaction which
--    set `app.current_user_id` read that user's own membership rows in every
--    business. It is how the account menu lists "your workplaces". Permissive
--    policies OR together, but this one grants nothing unless that GUC is set,
--    and only `lib/auth/workplaces.ts` sets it, in its own transaction. Writes
--    stay under `tenant_isolation` alone.
-- 2. `workplace_handoff`: a single-use token, valid for 60 seconds, that the
--    target host trades for a session of its own. Tenant-scoped on the TARGET
--    business. Its foreign keys cascade from the source session and from the
--    membership, so signing out, a password reset or losing the membership
--    kills any token in flight.
--
-- Additive and idempotent (ADR 0013).
DROP POLICY IF EXISTS "membership_self_read" ON "public"."membership";--> statement-breakpoint
CREATE POLICY "membership_self_read" ON "public"."membership" FOR SELECT
  USING (user_id = nullif(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."workplace_handoff" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"session_token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."workplace_handoff"
    ADD CONSTRAINT "workplace_handoff_session_token_hash_session_token_hash_fk"
    FOREIGN KEY ("session_token_hash") REFERENCES "public"."session"("token_hash") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."workplace_handoff"
    ADD CONSTRAINT "workplace_handoff_membership_fk"
    FOREIGN KEY ("user_id","business_id") REFERENCES "public"."membership"("user_id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workplace_handoff_business_id_idx" ON "public"."workplace_handoff" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workplace_handoff_session_token_hash_idx" ON "public"."workplace_handoff" USING btree ("session_token_hash");--> statement-breakpoint
ALTER TABLE "public"."workplace_handoff" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."workplace_handoff" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."workplace_handoff";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."workplace_handoff"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
