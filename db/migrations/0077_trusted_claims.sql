-- Trusted employees take open shifts without approval (M49-WP1, ADR 0048).
--
-- `employee.claims_without_approval` is the owner's per-person switch. False
-- for every existing row, so no claim changes path until an owner opts a
-- person in. `shift_swap_request.auto_approved` records that a claim was
-- approved by the claim itself, with `decided_by_user_id` left null.
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "claims_without_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_swap_request"
  ADD COLUMN IF NOT EXISTS "auto_approved" boolean DEFAULT false NOT NULL;
