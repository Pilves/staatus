-- Withdraw a mistakenly-filed erasure request (owner GDPR page polish).
--
-- An owner who fat-fingered "Request erasure" on the wrong person had no
-- self-service undo (§2.5): the row could only become fulfilled, never
-- cancelled. `withdrawn_at`/`withdrawn_by_user_id` mirror
-- `requested_by_user_id`, so the cancellation is dated and attributed the
-- same way the request itself is.
--
-- Withdrawing never deletes the row or touches anonymisation — hard deletion
-- is still not used, and a withdrawn row stays in the log for audit. It only
-- marks the record so the log and the 25-day alert
-- (lib/jobs/gdpr-erasure-alert.ts) stop treating it as open.
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "scheduling"."gdpr_erasure_requests"
  ADD COLUMN IF NOT EXISTS "withdrawn_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scheduling"."gdpr_erasure_requests"
  ADD COLUMN IF NOT EXISTS "withdrawn_by_user_id" uuid;--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "scheduling"."gdpr_erasure_requests"
    ADD CONSTRAINT "gdpr_erasure_requests_withdrawn_by_user_id_user_id_fk"
    FOREIGN KEY ("withdrawn_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
