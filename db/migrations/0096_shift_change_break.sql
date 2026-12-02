-- M55-WP57. A change to a shift's planned break (ADR 0059) is a change to the
-- shift, so it appends a `break` row to its history like a retime (M56-WP14),
-- with the break after and before it. Both columns stay null on every other
-- row, and no existing row changes; the kind check only widens.
-- Hand-written and idempotent per ADR 0013.
ALTER TABLE "scheduling"."shift_change" ADD COLUMN IF NOT EXISTS "break_minutes" smallint;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_change" ADD COLUMN IF NOT EXISTS "previous_break_minutes" smallint;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_change" DROP CONSTRAINT IF EXISTS "shift_change_kind_ck";--> statement-breakpoint
ALTER TABLE "scheduling"."shift_change" ADD CONSTRAINT "shift_change_kind_ck" CHECK ("scheduling"."shift_change"."kind" in ('create', 'assign', 'reassign', 'unassign', 'retime', 'break', 'remove', 'restore', 'publish', 'discard', 'auto_assign'));
