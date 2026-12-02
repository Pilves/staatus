-- An owner-entered availability exception saved twice was stored twice:
-- `addAvailabilityException` was a plain insert with nothing unique behind
-- it, so a retried or replayed submit doubled the row. The employee's own
-- days off already have `availability_exception_day_off_uq`; this is the
-- owner's counterpart. One fact per row: the same employee, date, answer,
-- kind and window is one row. Different windows on one date stay separate
-- rows, which the rule layer reads as a union. Leave-made rows are excluded:
-- approval inserts them and withdrawal deletes them by `leave_request_id`.
--
-- Whole-day rows carry null times, which a unique index treats as distinct,
-- hence the coalesce (a window at 00:00 cannot also end at 00:00: the input
-- refuses a zero-length window, so it cannot collide with a whole day).
--
-- Duplicates already stored are collapsed to the oldest row first, or the
-- index could not be built. The table forces row level security, and the
-- migration runs as its owner without a tenant context, so the delete needs
-- a temporary permissive policy, as 0015 did.
--
-- Hand-written and idempotent per ADR 0013.
CREATE POLICY "migration_0056_dedupe" ON "scheduling"."availability_exception" USING (true) WITH CHECK (true);--> statement-breakpoint
DELETE FROM "scheduling"."availability_exception" a
 USING "scheduling"."availability_exception" b
 WHERE a."leave_request_id" IS NULL AND NOT a."set_by_employee"
   AND b."leave_request_id" IS NULL AND NOT b."set_by_employee"
   AND a."employee_id" = b."employee_id"
   AND a."exception_date" = b."exception_date"
   AND a."is_available" = b."is_available"
   AND a."kind" = b."kind"
   AND a."start_time" IS NOT DISTINCT FROM b."start_time"
   AND a."end_time" IS NOT DISTINCT FROM b."end_time"
   AND (a."created_at", a."id") > (b."created_at", b."id");--> statement-breakpoint
DROP POLICY "migration_0056_dedupe" ON "scheduling"."availability_exception";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "availability_exception_owner_uq"
  ON "scheduling"."availability_exception" USING btree (
    "employee_id", "exception_date", "is_available", "kind",
    coalesce("start_time", '00:00'::time), coalesce("end_time", '00:00'::time)
  )
  WHERE "scheduling"."availability_exception"."leave_request_id" IS NULL
    AND NOT "scheduling"."availability_exception"."set_by_employee";
