-- People who have left (M56-WP3, ADR 0061).
--
-- `employee.left_on` is the first local day the person no longer works for
-- the business, read in its time zone (ADR 0033). From that day they have no
-- access to it, are in no candidate pool and come off draft shifts; null for
-- everyone until an owner or their location manager marks them, and cleared
-- again when they are brought back.
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "left_on" date;
