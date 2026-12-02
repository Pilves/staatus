CREATE TABLE IF NOT EXISTS "scheduling"."employee_pair_rule" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"other_employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "employee_pair_rule_business_id_employee_id_other_employee_id_kind_pk" PRIMARY KEY("business_id","employee_id","other_employee_id","kind"),
	CONSTRAINT "employee_pair_rule_kind_check" CHECK ("scheduling"."employee_pair_rule"."kind" in ('avoid', 'mentor')),
	CONSTRAINT "employee_pair_rule_distinct_check" CHECK ("scheduling"."employee_pair_rule"."employee_id" <> "scheduling"."employee_pair_rule"."other_employee_id"),
	CONSTRAINT "employee_pair_rule_order_check" CHECK ("scheduling"."employee_pair_rule"."kind" <> 'avoid' or "scheduling"."employee_pair_rule"."employee_id" < "scheduling"."employee_pair_rule"."other_employee_id")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."employee_pair_rule" ADD CONSTRAINT "employee_pair_rule_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."employee_pair_rule" ADD CONSTRAINT "employee_pair_rule_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."employee_pair_rule" ADD CONSTRAINT "employee_pair_rule_other_fk" FOREIGN KEY ("other_employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE scheduling.employee_pair_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.employee_pair_rule FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.employee_pair_rule;
CREATE POLICY tenant_isolation ON scheduling.employee_pair_rule
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
