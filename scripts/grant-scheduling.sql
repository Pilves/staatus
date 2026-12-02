-- Grants the application role access to the scheduling module's schema.
--
-- Same failure mode as scripts/grant-pgboss.sql: migrations create
-- `scheduling` as the OWNER role, so the schema and its tables are owned by the
-- owner and the app role — a separate non-superuser login in CI and in
-- production — has no rights on any of it. The default privileges provisioned
-- at role creation cover only `public`, so every scheduling query would fail
-- with "permission denied for schema scheduling".
--
-- DML only, deliberately NO CREATE: the app never issues DDL, migrations own
-- the schema. RLS still applies on top of these grants (FORCE ROW LEVEL
-- SECURITY plus the tenant_isolation policy); a grant is not an isolation hole.
-- Idempotent, and must be run after every `drizzle-kit migrate` — CI does so in
-- both jobs; any other deployment path has to do the same.
DO $$
DECLARE
  app_role text := current_setting('platvorm.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    RAISE EXCEPTION 'platvorm.app_role must be set, e.g. -c "set platvorm.app_role = ''platvorm_app''"';
  END IF;
  IF to_regnamespace('scheduling') IS NULL THEN
    RAISE NOTICE 'scheduling schema does not exist yet; nothing to grant';
    RETURN;
  END IF;

  EXECUTE format('GRANT USAGE ON SCHEMA scheduling TO %I', app_role);
  -- Belt and braces: if an earlier run granted CREATE, take it back.
  EXECUTE format('REVOKE CREATE ON SCHEMA scheduling FROM %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA scheduling TO %I', app_role);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA scheduling TO %I', app_role);
  -- Tables a later migration adds must be reachable without editing this file.
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA scheduling GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', app_role);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA scheduling GRANT USAGE, SELECT ON SEQUENCES TO %I', app_role);
  -- Append-only records: the app adds and reads rows and never rewrites one
  -- . After the blanket grant above, which would otherwise hand
  -- UPDATE and DELETE back on every run; ownership cascades (a business or
  -- location removed) run as the owner and are unaffected.
  IF to_regclass('scheduling.shift_change') IS NOT NULL THEN
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON scheduling.shift_change FROM %I', app_role);
  END IF;
END
$$;
