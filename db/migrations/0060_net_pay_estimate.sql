-- #376, ADR 0034. The net pay ESTIMATE: the owner's switch per business and
-- one tax profile per employee, both owner-only (read only by the payroll
-- operations, like `pay_rate`). `settings` is validated by the jurisdiction's
-- zod schema in modules/scheduling/server/payroll/net/, not by the database.
--
-- Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."employee_tax_profile" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"jurisdiction" varchar(8) NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_tax_profile_business_id_employee_id_pk" PRIMARY KEY("business_id","employee_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduling"."net_pay_setting" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."employee_tax_profile" ADD CONSTRAINT "employee_tax_profile_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."employee_tax_profile" ADD CONSTRAINT "employee_tax_profile_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."net_pay_setting" ADD CONSTRAINT "net_pay_setting_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE scheduling.employee_tax_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.employee_tax_profile FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.employee_tax_profile;
CREATE POLICY tenant_isolation ON scheduling.employee_tax_profile
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE scheduling.net_pay_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.net_pay_setting FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.net_pay_setting;
CREATE POLICY tenant_isolation ON scheduling.net_pay_setting
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
