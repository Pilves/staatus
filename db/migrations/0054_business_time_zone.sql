-- Issue #374, ADR 0033. A tenant's time zone is its own setting, not a
-- property of its jurisdiction: labour law and geography are independent.
-- Every existing tenant ran on the zone the 'ET' rule set carried, so the
-- default backfills exactly that and changes no stored instant. A tenant that
-- is somewhere else is corrected by an owner-run ops step
-- (docs/operations/time-zone-correction.md), never by a migration.
--
-- Hand-written and idempotent per ADR 0013.
ALTER TABLE "business" ADD COLUMN IF NOT EXISTS "time_zone" varchar(64) DEFAULT 'Europe/Tallinn' NOT NULL;
