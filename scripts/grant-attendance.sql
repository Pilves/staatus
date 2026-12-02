-- Grants the application role access to the attendance module's schema.
--
-- Same failure mode as scripts/grant-scheduling.sql: migrations create
-- `attendance` as the OWNER role, so the schema and its tables are owned by the
-- owner and the app role — a separate non-superuser login in CI and in
-- production — has no rights on any of it. The default privileges provisioned
-- at role creation cover only `public`, so every attendance query would fail
-- with "permission denied for schema attendance".
--
-- DML only, deliberately NO CREATE: the app never issues DDL, migrations own
-- the schema. RLS still applies on top of these grants (FORCE ROW LEVEL
-- SECURITY plus the tenant_isolation policy); a grant is not an isolation hole.
-- Idempotent, and must be run after every `drizzle-kit migrate` — CI, the local
-- scratch-database script and the deployer each loop over scripts/grant-*.sql
-- and pick this file up without being edited.
DO $$
DECLARE
  app_role text := current_setting('platvorm.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    RAISE EXCEPTION 'platvorm.app_role must be set, e.g. -c "set platvorm.app_role = ''platvorm_app''"';
  END IF;
  IF to_regnamespace('attendance') IS NULL THEN
    RAISE NOTICE 'attendance schema does not exist yet; nothing to grant';
    RETURN;
  END IF;

  EXECUTE format('GRANT USAGE ON SCHEMA attendance TO %I', app_role);
  -- Belt and braces: if an earlier run granted CREATE, take it back.
  EXECUTE format('REVOKE CREATE ON SCHEMA attendance FROM %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA attendance TO %I', app_role);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA attendance TO %I', app_role);
  -- Tables a later migration adds must be reachable without editing this file.
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA attendance GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', app_role);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA attendance GRANT USAGE, SELECT ON SEQUENCES TO %I', app_role);
END
$$;
