-- Payroll, part of the Scheduling module (M28-WP5, docs/specifications/payroll.md, ADR 0028).
--
-- 1. `employee.pay_rate`, the text stub carried since 0000 and never written by
--    any code path, becomes an hourly rate in euros. A value that is not a
--    plain decimal becomes null rather than failing the deploy: nothing in the
--    product ever wrote one, so there is nothing to lose.
-- 2. `employee.contract_weekly_hours` is the agreed working time the overtime
--    threshold is computed from (TLS §43, §44). Null means not recorded, and
--    the export then leaves overtime blank instead of guessing full time.
--
-- Additive and idempotent (ADR 0013). No new table, so no new policy: both
-- columns live on `public.employee`, which already has FORCE RLS. No new
-- module value: payroll is gated by scheduling access.
DO $$ BEGIN
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'employee' AND column_name = 'pay_rate') = 'text' THEN
    ALTER TABLE "public"."employee" ALTER COLUMN "pay_rate" TYPE numeric(8, 2)
      USING CASE WHEN btrim("pay_rate") ~ '^[0-9]{1,6}([.,][0-9]{1,2})?$'
        THEN replace(btrim("pay_rate"), ',', '.')::numeric(8, 2) END;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "public"."employee" ADD COLUMN IF NOT EXISTS "contract_weekly_hours" numeric(3, 1);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_pay_rate_ck"
    CHECK ("pay_rate" is null or "pay_rate" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_contract_weekly_hours_ck"
    CHECK ("contract_weekly_hours" is null or ("contract_weekly_hours" > 0 and "contract_weekly_hours" <= 40));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
