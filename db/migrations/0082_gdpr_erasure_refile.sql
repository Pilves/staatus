-- One live erasure request per person, any number of withdrawn ones
-- (M55-WP28, owner decision 2026-10-27).
--
-- `0020` made `employee_id` unique: Article 17 is one request about one
-- subject. `0035` then let a mistaken request be withdrawn by keeping the row
-- and marking it, so the withdrawn row went on holding the person's only slot.
-- Nobody could file a real request for them again (the insert's ON CONFLICT
-- did nothing), and the retention sweep, which skipped anyone with a row,
-- never reached them either.
--
-- Uniqueness now covers only live rows, open or fulfilled. A second live
-- request is still refused, so a repeated click and the sweep-then-request
-- case `0020` describes still land on the existing record. Withdrawn rows stay
-- in the log as they are; nothing is deleted or rewritten.
--
-- The index is built before the constraint goes, so the column is never
-- without a guard; existing rows satisfy it because they satisfied the full
-- constraint. Idempotent (ADR 0013). Not expand/contract: a release from
-- before this one conflicts on `(employee_id)` without the predicate, which
-- only the dropped constraint could serve, so on this schema its request
-- filing and retention log insert fail with 42P10 and write nothing. Code
-- first would be worse: on the full constraint the new sweep would anonymise
-- someone whose only row is withdrawn and then log nothing, its insert
-- conflicting with that row. The window is accepted (owner, 2026-10-27).
CREATE UNIQUE INDEX IF NOT EXISTS "gdpr_erasure_requests_employee_id_live_uq"
  ON "scheduling"."gdpr_erasure_requests" USING btree ("employee_id")
  WHERE "scheduling"."gdpr_erasure_requests"."withdrawn_at" is null;--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests"
  DROP CONSTRAINT IF EXISTS "gdpr_erasure_requests_employee_id_uq";
