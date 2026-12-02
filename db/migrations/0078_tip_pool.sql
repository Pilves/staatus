-- M53-WP3. Tip pooling: a saved split of one location's tips over a range of
-- business-calendar dates, by hours worked, between kitchen and other staff.
-- `tip_pool` is the calculation as saved, `tip_allocation` one person's share
-- of it. Both are snapshots: later attendance corrections never change them.
--
-- Hand-written and idempotent per ADR 0013. Composite (x_id, business_id)
-- references like every attendance table (ADR 0003); `public.user` stays
-- single-column.
DO $$
BEGIN
  CREATE TYPE "attendance"."tip_group" AS ENUM('kitchen', 'staff');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."tip_pool" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"total_cents" integer NOT NULL,
	"kitchen_basis_points" integer NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tip_pool_idempotency_uq" UNIQUE("business_id","idempotency_key"),
	CONSTRAINT "tip_pool_id_business_id_uq" UNIQUE("id","business_id"),
	CONSTRAINT "tip_pool_total_ck" CHECK ("attendance"."tip_pool"."total_cents" between 1 and 10000000),
	CONSTRAINT "tip_pool_kitchen_ck" CHECK ("attendance"."tip_pool"."kitchen_basis_points" between 0 and 10000),
	CONSTRAINT "tip_pool_fingerprint_ck" CHECK ("attendance"."tip_pool"."fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "tip_pool_period_ck" CHECK ("attendance"."tip_pool"."period_from" <= "attendance"."tip_pool"."period_to" and "attendance"."tip_pool"."period_to" - "attendance"."tip_pool"."period_from" < 62)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance"."tip_allocation" (
	"pool_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"tip_group" "attendance"."tip_group" NOT NULL,
	"worked_minutes" integer NOT NULL,
	"amount_cents" integer NOT NULL,
	CONSTRAINT "tip_allocation_pk" PRIMARY KEY("pool_id","employee_id"),
	CONSTRAINT "tip_allocation_minutes_ck" CHECK ("attendance"."tip_allocation"."worked_minutes" >= 0),
	CONSTRAINT "tip_allocation_amount_ck" CHECK ("attendance"."tip_allocation"."amount_cents" >= 0)
);
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."tip_pool" ADD CONSTRAINT "tip_pool_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."tip_pool" ADD CONSTRAINT "tip_pool_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."tip_pool" ADD CONSTRAINT "tip_pool_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."tip_allocation" ADD CONSTRAINT "tip_allocation_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."tip_allocation" ADD CONSTRAINT "tip_allocation_pool_fk" FOREIGN KEY ("pool_id","business_id") REFERENCES "attendance"."tip_pool"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "attendance"."tip_allocation" ADD CONSTRAINT "tip_allocation_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tip_pool_business_id_idx" ON "attendance"."tip_pool" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tip_pool_location_created_idx" ON "attendance"."tip_pool" USING btree ("business_id","location_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tip_allocation_business_id_idx" ON "attendance"."tip_allocation" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tip_allocation_employee_idx" ON "attendance"."tip_allocation" USING btree ("business_id","employee_id");--> statement-breakpoint
-- Same tenant predicate as 0025; the nullif() is load-bearing on a pooled connection.
ALTER TABLE "attendance"."tip_pool" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."tip_pool" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."tip_pool";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."tip_pool"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "attendance"."tip_allocation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance"."tip_allocation" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "attendance"."tip_allocation";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance"."tip_allocation"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
