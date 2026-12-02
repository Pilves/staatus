-- Scoped API tokens (M29-WP1, ADR 0029).
--
-- An owner issues a named, scoped, expiring bearer credential from Settings.
-- Only the SHA-256 digest is stored; `token_prefix` is the short public part
-- the list shows. Tenant-scoped like every public table but `business` and
-- `user` (ADR 0002). The membership foreign key cascades, so losing the role
-- in the business deletes the token outright; `lib/auth/tenant-access.ts`
-- recomputes the issuer's authority on every use besides, so a demotion
-- narrows a token at once. `scopes` is checked against the closed list the
-- catalog grants from, so no row can ever carry a scope no operation knows.
--
-- Additive and idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "public"."api_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"token_prefix" varchar(8) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_token_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "api_token_scopes_ck" CHECK (cardinality("scopes") >= 1 and "scopes" <@ array['schedule:read','schedule:write','schedule:publish','people:read','attendance:read','requests:write']::text[])
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."api_token"
    ADD CONSTRAINT "api_token_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."api_token"
    ADD CONSTRAINT "api_token_membership_fk"
    FOREIGN KEY ("user_id","business_id") REFERENCES "public"."membership"("user_id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_token_business_id_idx" ON "public"."api_token" USING btree ("business_id");--> statement-breakpoint
ALTER TABLE "public"."api_token" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."api_token" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."api_token";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."api_token"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
