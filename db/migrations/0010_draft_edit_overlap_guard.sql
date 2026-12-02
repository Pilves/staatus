-- M1-WP6. A draft edit is never rule-checked before it is written: the rules
-- produce warnings and never block the manager (Scheduling.md §3.1 step 3).
-- Two assignments for the same person at the same time are not a warning
-- though — nobody can work two shifts at once — so the database refuses them.
--
-- `shift_assignment` carries neither the time nor the period; both live on
-- `shift`, and an exclusion constraint can only read columns of its own table.
-- They are denormalised here and kept true by triggers rather than by the
-- application: a constraint a writer can forget to feed is not a constraint.
--
-- Scoped to the period on purpose. A regeneration is a *parallel* version of
-- the same location and dates (§3.1 step 2) and reassigns the same people to
-- the same hours as the version it supersedes, so an unscoped constraint would
-- fail every regeneration on its first assignment. Overlaps across periods —
-- two locations, one person — stay a `daily_rest` warning, which is what the
-- rules already report.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment"
  ADD COLUMN "period_id" uuid,
  ADD COLUMN "time_range" tstzrange;--> statement-breakpoint
-- The backfill needs policies of its own, or it silently matches nothing.
-- `shift` and `shift_assignment` both have FORCE ROW LEVEL SECURITY, which
-- applies to the table owner too, and a migration runs with no
-- `app.current_business_id` — so `tenant_isolation` evaluates
-- `business_id = NULL` and this UPDATE reports `UPDATE 0` without failing. The
-- `SET NOT NULL` below then fails on any database that already holds
-- assignments, which is every deployed one; a database migrated from empty has
-- no rows here yet, so CI cannot see it.
--
-- drizzle-kit runs all pending migrations inside one transaction, so neither
-- policy can outlive a failure.
CREATE POLICY "migration_0010_backfill" ON "scheduling"."shift_assignment"
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "migration_0010_backfill" ON "scheduling"."shift"
  USING (true) WITH CHECK (true);--> statement-breakpoint
UPDATE "scheduling"."shift_assignment" a
  SET "period_id" = s."period_id", "time_range" = s."time_range"
  FROM "scheduling"."shift" s
  WHERE s."id" = a."shift_id" AND s."business_id" = a."business_id";--> statement-breakpoint
DROP POLICY "migration_0010_backfill" ON "scheduling"."shift";--> statement-breakpoint
DROP POLICY "migration_0010_backfill" ON "scheduling"."shift_assignment";--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment"
  ALTER COLUMN "period_id" SET NOT NULL,
  ALTER COLUMN "time_range" SET NOT NULL;--> statement-breakpoint
-- Invoker rights, not SECURITY DEFINER: the shift must be visible under the
-- caller's own tenant context or the insert has no business happening.
--
-- Guarded with FOUND rather than an unconditional SELECT INTO: a
-- data-modifying CTE that inserts the shift and its assignment in the same
-- statement (materialiseDraft's override copy) runs both against the
-- statement's one snapshot, so this trigger's own lookup cannot see a shift
-- that CTE just wrote. When that happens the caller supplies period_id and
-- time_range directly in its INSERT; an unconditional overwrite would null
-- them back out, so this only overwrites what it can actually verify.
CREATE FUNCTION "scheduling"."shift_assignment_denormalise"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_period_id uuid;
  v_time_range tstzrange;
BEGIN
  SELECT s.period_id, s.time_range INTO v_period_id, v_time_range
  FROM scheduling.shift s
  WHERE s.id = NEW.shift_id AND s.business_id = NEW.business_id;
  IF FOUND THEN
    NEW.period_id := v_period_id;
    NEW.time_range := v_time_range;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "shift_assignment_denormalise"
  BEFORE INSERT OR UPDATE OF "shift_id" ON "scheduling"."shift_assignment"
  FOR EACH ROW EXECUTE FUNCTION "scheduling"."shift_assignment_denormalise"();--> statement-breakpoint
-- Moving a shift must move its assignment with it, or the guard silently
-- protects a time the shift no longer occupies.
CREATE FUNCTION "scheduling"."shift_assignment_resync"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE scheduling.shift_assignment a
     SET period_id = NEW.period_id, time_range = NEW.time_range
   WHERE a.shift_id = NEW.id AND a.business_id = NEW.business_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "shift_assignment_resync"
  AFTER UPDATE OF "time_range", "period_id" ON "scheduling"."shift"
  FOR EACH ROW
  WHEN (OLD."time_range" IS DISTINCT FROM NEW."time_range"
        OR OLD."period_id" IS DISTINCT FROM NEW."period_id")
  EXECUTE FUNCTION "scheduling"."shift_assignment_resync"();--> statement-breakpoint
ALTER TABLE "scheduling"."shift_assignment"
  ADD CONSTRAINT "shift_assignment_no_overlap"
  EXCLUDE USING gist ("period_id" WITH =, "employee_id" WITH =, "time_range" WITH &&);
