-- Issue #375 WP1, ADR 0035. A business's pay policy: supplement percentages,
-- night window and the public holidays that do not count. No row means the
-- jurisdiction's defaults, which for 'ET' are the constants payroll used
-- before this table, so nothing an existing tenant exports changes.
-- `jurisdiction` records which rule set the row was saved under: a row saved
-- under another jurisdiction is ignored rather than carried across.
--
-- Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."pay_policy" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"jurisdiction" varchar(8) NOT NULL,
	"night_percent" numeric(5, 2) NOT NULL,
	"holiday_percent" numeric(5, 2) NOT NULL,
	"overtime_percent" numeric(5, 2) NOT NULL,
	"night_start_minute" smallint NOT NULL,
	"night_end_minute" smallint NOT NULL,
	"excluded_holidays" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_policy_percent_ck" CHECK ("scheduling"."pay_policy"."night_percent" >= 0 and "scheduling"."pay_policy"."holiday_percent" >= 0 and "scheduling"."pay_policy"."overtime_percent" >= 0),
	CONSTRAINT "pay_policy_night_ck" CHECK ("scheduling"."pay_policy"."night_start_minute" between 0 and 1439 and "scheduling"."pay_policy"."night_end_minute" between 0 and 1439 and "scheduling"."pay_policy"."night_start_minute" <> "scheduling"."pay_policy"."night_end_minute")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "scheduling"."pay_policy" ADD CONSTRAINT "pay_policy_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE scheduling.pay_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.pay_policy FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.pay_policy;
CREATE POLICY tenant_isolation ON scheduling.pay_policy
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
