-- Erasures fulfilled before 0031 have a legal record but no roster marker.
-- Use that record's timestamp, never the employee's name. Existing markers
-- and all historical assignments remain unchanged.
--
-- FORCE RLS applies to the migration owner too (ADR 0013). These temporary
-- policies are restricted to that owner and removed in the same migration
-- transaction; the application's tenant policies are never changed.
CREATE POLICY "migration_0037_backfill" ON "public"."employee"
  TO CURRENT_USER USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "migration_0037_backfill" ON "scheduling"."gdpr_erasure_requests"
  FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
UPDATE "public"."employee" AS employee
   SET "erased_at" = request."fulfilled_at"
  FROM "scheduling"."gdpr_erasure_requests" AS request
 WHERE employee."id" = request."employee_id"
   AND employee."business_id" = request."business_id"
   AND employee."erased_at" IS NULL
   AND request."fulfilled_at" IS NOT NULL;
--> statement-breakpoint
DROP POLICY "migration_0037_backfill" ON "scheduling"."gdpr_erasure_requests";
--> statement-breakpoint
DROP POLICY "migration_0037_backfill" ON "public"."employee";
