-- M43-WP1, ADR 0046. A pay rate is euros an hour or a monthly salary. A
-- salary is set on a person for every role and dated like any rate, so a
-- raise never reprices work already done; every existing row is hourly.
-- Hand-written and idempotent per ADR 0013.
ALTER TABLE "scheduling"."pay_rate" ADD COLUMN IF NOT EXISTS "per" text DEFAULT 'hour' NOT NULL;
--> statement-breakpoint
ALTER TABLE "scheduling"."pay_rate" DROP CONSTRAINT IF EXISTS "pay_rate_per_ck";
--> statement-breakpoint
ALTER TABLE "scheduling"."pay_rate" ADD CONSTRAINT "pay_rate_per_ck" CHECK ("scheduling"."pay_rate"."per" = 'hour' or ("scheduling"."pay_rate"."per" = 'month' and "scheduling"."pay_rate"."employee_id" is not null and "scheduling"."pay_rate"."role_id" is null));
