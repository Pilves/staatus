-- Forward repair (ADR 0013), the same shape as 0019.
--
-- `0019` (when 1790000000000) reached production before `0016`, `0017` and
-- `0018` (when 1789860000000 / 1789870000000 / 1789871000000, numbered below
-- it at rebase so the journal stays increasing). drizzle's migrator applies
-- only entries newer than the last `created_at` a database has recorded, so
-- production recorded 0019 first and skipped all three for good — verified
-- read-only on 2026-09-20: no 'accepted' swap status, no "user".google_sub,
-- no public.business_logo. Swap-accept, Google SSO and logo upload therefore
-- fail on olek.app while every fresh database (CI, scratch) is fine.
--
-- Every statement below is a no-op where 0016, 0017 and 0018 did run.

-- 0016: the colleague-has-agreed state between pending and the manager's decision.
ALTER TYPE "scheduling"."swap_status" ADD VALUE IF NOT EXISTS 'accepted' AFTER 'pending';--> statement-breakpoint

-- 0017: Google `sub` of a linked account, unique per account.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "google_sub" varchar(255);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "user" ADD CONSTRAINT "user_google_sub_unique" UNIQUE("google_sub");
EXCEPTION
 WHEN duplicate_table OR duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 0018: tenant logo bytes, tenant-scoped like every other public table (ADR 0002).
CREATE TABLE IF NOT EXISTS "business_logo" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"content_type" varchar(32) NOT NULL,
	"bytes" bytea NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "business_logo" ADD CONSTRAINT "business_logo_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "public"."business_logo" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."business_logo" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "public"."business_logo";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "public"."business_logo"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
