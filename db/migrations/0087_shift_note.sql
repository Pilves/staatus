-- M56-WP10. A manager's plain-text note on one shift, for whoever works it.
-- It is part of the shift: copied with it into the next version, never
-- written to a published version (§3.1). Hand-written and idempotent per ADR 0013.
ALTER TABLE "scheduling"."shift" ADD COLUMN IF NOT EXISTS "note" text;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."shift" ADD CONSTRAINT "shift_note_ck" CHECK (char_length(trim("scheduling"."shift"."note")) between 1 and 500);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
