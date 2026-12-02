-- Per-employee summed-working-time flag (M9-WP11, Scheduling.md §3.3, TLS §52(2)).
--
-- Marks a contract where summed working time (tööaja summeerimine) has been
-- agreed. Lets the generator apply the reduced 36 h weekly-rest minimum
-- instead of the standard 48 h for this employee, but only when the
-- accounting-period average rest still reaches 48 h
-- (modules/scheduling/rules/weekly-rest.ts). Defaults to false for every
-- existing row: the standard 48 h stays in force until an owner explicitly
-- marks a contract, so no employee's rest protection is loosened by this
-- migration on its own.
--
-- Additive and idempotent (ADR 0013).
ALTER TABLE "public"."employee"
  ADD COLUMN IF NOT EXISTS "summed_working_time" boolean DEFAULT false NOT NULL;
