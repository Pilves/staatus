-- A completion may lose its completer (M57-WP17, PM decision 2026-10-29).
-- Erasure takes the person's login off the tasks they completed, so a login
-- later linked to a new employee record does not bring their completions back
-- (tasks.md §3d.6). The check now refuses only a completer without a
-- completion. It is weaker than the old one, so every existing row satisfies
-- it and none migrates.
--
-- Additive and idempotent (ADR 0013), as 0097: drop then re-add, so a second
-- run is a no-op rather than a `duplicate_object` failure.
ALTER TABLE "tasks"."task" DROP CONSTRAINT IF EXISTS "task_completed_ck";--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "tasks"."task"
    ADD CONSTRAINT "task_completed_ck" CHECK ("tasks"."task"."completed_by_user_id" is null or "tasks"."task"."completed_at" is not null);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
