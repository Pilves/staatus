-- ADR 0038. An optional hourly rate on the role: what anyone working a shift
-- of that role is paid unless their own `employee.pay_rate` says otherwise.
-- Same type and check as `employee.pay_rate` (0045), and owner-only like it:
-- read only by the payroll operations and the owner's role form.
--
-- Hand-written and idempotent per ADR 0013.
ALTER TABLE "public"."role" ADD COLUMN IF NOT EXISTS "pay_rate" numeric(8, 2);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "public"."role" ADD CONSTRAINT "role_pay_rate_ck"
    CHECK ("pay_rate" is null or "pay_rate" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
