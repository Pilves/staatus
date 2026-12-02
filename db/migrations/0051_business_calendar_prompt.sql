-- The owner's "Not now" on the Overview's Connect Google Calendar card
-- (scheduling.md §3.5): when it was chosen, per business, so the card stays
-- away until the owner connects. Null means the card may show.
--
-- Hand-written and idempotent per ADR 0013. Numbered 0051 because 0049 and
-- 0050 are held by open pull requests; the journal allows gaps and `when` is
-- what production orders by.
ALTER TABLE "public"."business" ADD COLUMN IF NOT EXISTS "calendar_prompt_dismissed_at" timestamp with time zone;
