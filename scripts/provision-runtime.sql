\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('platvorm.app_role', :'app_role', true);

-- Run as the role that applied migrations, after each application upgrade.
DO $$
DECLARE
  runtime_role pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT runtime_role FROM pg_roles WHERE rolname = current_setting('platvorm.app_role');
  IF NOT runtime_role.rolcanlogin OR runtime_role.rolsuper OR runtime_role.rolbypassrls
    OR runtime_role.rolcreatedb OR runtime_role.rolcreaterole OR runtime_role.rolreplication
    OR runtime_role.rolconfig IS NOT NULL
    OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = runtime_role.oid)
    OR EXISTS (SELECT FROM pg_auth_members WHERE member = runtime_role.oid OR roleid = runtime_role.oid)
    OR EXISTS (SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = runtime_role.oid AND deptype = 'o')
    OR has_database_privilege(runtime_role.oid, current_database(), 'CREATE')
    OR EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_(toast_)?temp_' AND has_schema_privilege(runtime_role.oid, oid, 'CREATE'))
  THEN RAISE EXCEPTION 'Choose a restricted application login without ownership, creation privileges or inherited roles';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = 'public.business'::regclass AND relowner = current_user::regrole)
    OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = 'pgboss' AND nspowner = current_user::regrole)
  THEN RAISE EXCEPTION 'Connect as the role that applied the application migrations';
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), runtime_role.rolname);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', runtime_role.rolname);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', runtime_role.rolname);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', runtime_role.rolname);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', runtime_role.rolname);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', runtime_role.rolname);
END
$$;
\ir grant-public.sql
\ir grant-pgboss.sql
\ir grant-scheduling.sql
\ir grant-attendance.sql
\ir grant-tasks.sql
COMMIT;
