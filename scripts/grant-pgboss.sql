-- Grants the application role access to pg-boss's schema.
--
-- Migrations create the `pgboss` schema, and they run as the OWNER role, so the
-- schema and its tables are owned by the owner. The app connects as the
-- non-superuser app role, which therefore has no rights on any of it and fails
-- with "permission denied for schema pgboss" the moment it tries to enqueue —
-- i.e. password reset and owner invitations break, silently, only in a
-- deployment where those two roles differ.
--
-- DML only, deliberately NO CREATE. tests/password-reset-queue.test.ts asserts
--   NOT has_schema_privilege(current_user, 'pgboss', 'CREATE')
-- as a least-privilege property: the queues are declared partition=false, so
-- pg-boss needs no DDL at run time, and the app role must not be able to alter
-- the queue schema. Migrations own that.
-- Idempotent: safe to re-run after every migration, which is what the deployer does.
DO $$
DECLARE
  app_role text := current_setting('platvorm.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    RAISE EXCEPTION 'platvorm.app_role must be set, e.g. -v app_role=platvorm_app';
  END IF;
  IF to_regnamespace('pgboss') IS NULL THEN
    RAISE NOTICE 'pgboss schema does not exist yet; nothing to grant';
    RETURN;
  END IF;

  EXECUTE format('GRANT USAGE ON SCHEMA pgboss TO %I', app_role);
  -- Belt and braces: if an earlier run granted CREATE, take it back.
  EXECUTE format('REVOKE CREATE ON SCHEMA pgboss FROM %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO %I', app_role);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO %I', app_role);
  -- Tables pg-boss adds later (job partitions) must be reachable too.
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', app_role);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT USAGE, SELECT ON SEQUENCES TO %I', app_role);
END
$$;
