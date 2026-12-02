-- Employees' own AI agents (M103-WP1, ADR 0069).
--
-- `agent_grant` is one app (Claude, ChatGPT) an employee connected to their
-- own account in one business; `agent_token` holds the SHA-256 digests of the
-- bearer credentials it was issued, never the tokens. Both are tenant-scoped
-- with forced RLS like every public table but `business` and `user`
-- (ADR 0002). The membership foreign key cascades, so leaving the business
-- deletes the grant and its tokens; `lib/auth/employee-access.ts` recomputes
-- the person's authority from `employee.user_id` on every call besides, so
-- erasure, which severs that link, ends a grant at once.
--
-- Additive and idempotent (ADR 0013).
CREATE TABLE IF NOT EXISTS "public"."agent_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"client_name" varchar(200) NOT NULL,
	"scopes" text[] NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_grant_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "agent_grant_scopes_ck" CHECK (cardinality("scopes") >= 1 and "scopes" <@ array['employee:read','employee:write']::text[])
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."agent_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_token_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "agent_token_kind_ck" CHECK ("kind" in ('access', 'refresh'))
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_grant"
    ADD CONSTRAINT "agent_grant_business_id_business_id_fk"
    FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_grant"
    ADD CONSTRAINT "agent_grant_membership_fk"
    FOREIGN KEY ("user_id","business_id") REFERENCES "public"."membership"("user_id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."agent_token"
    ADD CONSTRAINT "agent_token_grant_fk"
    FOREIGN KEY ("grant_id","business_id") REFERENCES "public"."agent_grant"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_grant_user_idx" ON "public"."agent_grant" USING btree ("business_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_token_grant_idx" ON "public"."agent_token" USING btree ("grant_id");--> statement-breakpoint
ALTER TABLE "public"."agent_grant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."agent_grant" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."agent_grant";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."agent_grant"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "public"."agent_token" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."agent_token" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."agent_token";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."agent_token"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
