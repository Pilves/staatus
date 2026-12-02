-- Employee erasure marker (demo QA 2026-09-24 B7, Scheduling.md §2.5).
--
-- `erased_at` is set when a GDPR erasure request is fulfilled. The row is
-- retained, as before, so assignments and hours stay queryable; the marker is
-- what lets the people list, the person page and the invitation flow treat
-- the record as closed instead of as a person called "[deleted]".
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "erased_at" timestamp with time zone;
