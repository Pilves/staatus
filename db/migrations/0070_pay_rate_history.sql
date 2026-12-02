-- Dated hourly rates (ADR 0044, owner ask 2026-10-06): a rate applies from a
-- day and work is paid at the rate in force on the day it starts, so a raise
-- never reprices work already done. A row names a role (its rate), a person
-- (their override for every role) or both (their override for that role); a
-- null rate ends the rate at that level from that day. The `pay_rate` columns
-- on employee and role are backfilled as rates in force since the beginning
-- and stay for the rollback path; nothing reads them afterwards.
--
-- Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."pay_rate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid,
	"role_id" uuid,
	"rate" numeric(8, 2),
	"effective_from" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_rate_key_uq" UNIQUE NULLS NOT DISTINCT("business_id","employee_id","role_id","effective_from"),
	CONSTRAINT "pay_rate_subject_ck" CHECK ("scheduling"."pay_rate"."employee_id" is not null or "scheduling"."pay_rate"."role_id" is not null),
	CONSTRAINT "pay_rate_rate_ck" CHECK ("scheduling"."pay_rate"."rate" is null or "scheduling"."pay_rate"."rate" >= 0)
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."pay_rate" ADD CONSTRAINT "pay_rate_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."pay_rate" ADD CONSTRAINT "pay_rate_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."pay_rate" ADD CONSTRAINT "pay_rate_role_fk" FOREIGN KEY ("role_id","business_id") REFERENCES "public"."role"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pay_rate_business_id_idx" ON "scheduling"."pay_rate" USING btree ("business_id");
--> statement-breakpoint
ALTER TABLE scheduling.pay_rate ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE scheduling.pay_rate FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON scheduling.pay_rate;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON scheduling.pay_rate
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
-- Every rate set so far has been in force for all work, so it starts at the epoch.
INSERT INTO scheduling.pay_rate (business_id, employee_id, role_id, rate, effective_from)
SELECT business_id, id, NULL, pay_rate, DATE '1970-01-01' FROM public.employee WHERE pay_rate IS NOT NULL
ON CONFLICT ON CONSTRAINT pay_rate_key_uq DO NOTHING;
--> statement-breakpoint
INSERT INTO scheduling.pay_rate (business_id, employee_id, role_id, rate, effective_from)
SELECT business_id, NULL, id, pay_rate, DATE '1970-01-01' FROM public.role WHERE pay_rate IS NOT NULL
ON CONFLICT ON CONSTRAINT pay_rate_key_uq DO NOTHING;
