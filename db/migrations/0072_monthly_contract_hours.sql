-- M42-WP2, ADR 0045. Agreed working time follows the business's hours basis:
-- a monthly business stores hours a month (full time over an average month is
-- 173.5), so the column widens past 99.9 and the ceiling rises to 174. The
-- 40 h weekly ceiling stays in the application for a weekly business.
-- Hand-written and idempotent per ADR 0013.
ALTER TABLE "public"."employee" DROP CONSTRAINT IF EXISTS "employee_contract_weekly_hours_ck";
--> statement-breakpoint
ALTER TABLE "public"."employee" ALTER COLUMN "contract_weekly_hours" SET DATA TYPE numeric(4, 1);
--> statement-breakpoint
ALTER TABLE "public"."employee" ADD CONSTRAINT "employee_contract_weekly_hours_ck" CHECK ("public"."employee"."contract_weekly_hours" is null or ("public"."employee"."contract_weekly_hours" > 0 and "public"."employee"."contract_weekly_hours" <= 174));
