SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- Retain historical shifts and dated role rates when a role is deleted.
-- Replace only the role references; the tenant-scoped composite keys and all
-- other cascade actions remain unchanged. No rows are changed by this migration.
DO $$
BEGIN
  ALTER TABLE "scheduling"."shift" DROP CONSTRAINT IF EXISTS "shift_role_fk";
  ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_role_fk"
    FOREIGN KEY ("role_id", "business_id") REFERENCES "public"."role" ("id", "business_id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
  ALTER TABLE "scheduling"."pay_rate" DROP CONSTRAINT IF EXISTS "pay_rate_role_fk";
  ALTER TABLE "scheduling"."pay_rate" ADD CONSTRAINT "pay_rate_role_fk"
    FOREIGN KEY ("role_id", "business_id") REFERENCES "public"."role" ("id", "business_id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
END $$;
