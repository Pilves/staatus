-- The `tasks:read` and `tasks:write` scopes (M57-WP9). Widens the closed scope
-- list the `api_token` check enforces, so an owner can mint a token for the
-- Tasks catalog operations. The new array is a strict superset of the old one,
-- so every existing row still satisfies the check and none migrates.
--
-- Additive and idempotent (ADR 0013), as 0069: drop then re-add, so a second
-- run is a no-op rather than a `duplicate_object` failure.
ALTER TABLE "public"."api_token" DROP CONSTRAINT IF EXISTS "api_token_scopes_ck";--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "public"."api_token"
    ADD CONSTRAINT "api_token_scopes_ck" CHECK (cardinality("scopes") >= 1 and "scopes" <@ array['schedule:read','schedule:write','schedule:publish','people:read','people:write','attendance:read','requests:write','tasks:read','tasks:write']::text[]);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
