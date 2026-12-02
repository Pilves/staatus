-- ADR 0039. Audited employee/month scheduling hours approvals; a revoked row
-- keeps the decision. Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."employee_hours_allowance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"month" date NOT NULL,
	"max_hours" numeric(7, 2) NOT NULL,
	"reason" text NOT NULL,
	"approved_by_user_id" uuid NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_by_user_id" uuid,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "employee_hours_allowance_month_check" CHECK (extract(day from "scheduling"."employee_hours_allowance"."month") = 1),
	CONSTRAINT "employee_hours_allowance_hours_check" CHECK ("scheduling"."employee_hours_allowance"."max_hours" > 0 and "scheduling"."employee_hours_allowance"."max_hours" <= 744),
	CONSTRAINT "employee_hours_allowance_reason_check" CHECK (length(trim("scheduling"."employee_hours_allowance"."reason")) between 1 and 500),
	CONSTRAINT "employee_hours_allowance_revocation_check" CHECK (("scheduling"."employee_hours_allowance"."revoked_at" is null) = ("scheduling"."employee_hours_allowance"."revoked_by_user_id" is null))
);
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."employee_hours_allowance" ADD CONSTRAINT "employee_hours_allowance_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."employee_hours_allowance" ADD CONSTRAINT "employee_hours_allowance_approved_by_user_id_user_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."employee_hours_allowance" ADD CONSTRAINT "employee_hours_allowance_revoked_by_user_id_user_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."employee_hours_allowance" ADD CONSTRAINT "employee_hours_allowance_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "employee_hours_allowance_active_uq" ON "scheduling"."employee_hours_allowance" USING btree ("business_id","employee_id","month") WHERE "scheduling"."employee_hours_allowance"."revoked_at" is null;
--> statement-breakpoint
ALTER TABLE scheduling.employee_hours_allowance ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.employee_hours_allowance FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.employee_hours_allowance;
CREATE POLICY tenant_isolation ON scheduling.employee_hours_allowance
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
