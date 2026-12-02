-- OAuth 2.1 for employees' own AI agents (M103-WP2, ADR 0069).
--
-- `agent_client` is an app that registered itself on the tenant host
-- (RFC 7591, public clients: a name and redirect URIs, no secret);
-- `agent_authorization_code` is a single-use, ten-minute code bound to the
-- client, the redirect URI, the PKCE challenge and the person who consented.
-- A grant now names its client, and a refresh token records when it was
-- exchanged so presenting it again revokes the grant. Tenant-scoped with
-- forced RLS (ADR 0002).
--
-- Additive and idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "public"."agent_client" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"client_name" varchar(200) NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_client_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "agent_client_redirect_uris_ck" CHECK (cardinality("redirect_uris") between 1 and 10)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."agent_authorization_code" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"code_challenge" varchar(128) NOT NULL,
	"redirect_uri" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"grant_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_authorization_code_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "agent_authorization_code_scopes_ck" CHECK (cardinality("scopes") >= 1 and "scopes" <@ array['employee:read','employee:write']::text[])
);--> statement-breakpoint
ALTER TABLE "public"."agent_grant" ADD COLUMN IF NOT EXISTS "client_id" uuid;--> statement-breakpoint
ALTER TABLE "public"."agent_token" ADD COLUMN IF NOT EXISTS "used_at" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_client"
    ADD CONSTRAINT "agent_client_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_authorization_code"
    ADD CONSTRAINT "agent_authorization_code_client_fk"
    FOREIGN KEY ("client_id","business_id") REFERENCES "public"."agent_client"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_authorization_code"
    ADD CONSTRAINT "agent_authorization_code_membership_fk"
    FOREIGN KEY ("user_id","business_id") REFERENCES "public"."membership"("user_id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_grant"
    ADD CONSTRAINT "agent_grant_client_fk"
    FOREIGN KEY ("client_id","business_id") REFERENCES "public"."agent_client"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "public"."agent_client" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."agent_client" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."agent_client";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."agent_client"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "public"."agent_authorization_code" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."agent_authorization_code" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."agent_authorization_code";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."agent_authorization_code"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
