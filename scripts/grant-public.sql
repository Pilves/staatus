-- Narrows the application role's rights on append-only `public` records.
--
-- Unlike the module schemas, `public` needs no grant here: the app role gets
-- DML on its tables from the default privileges set when the role is created.
-- That includes UPDATE and DELETE on records the app must only add to, so this
-- takes them back. Ownership cascades (a business removed) run as the owner and
-- are unaffected. Idempotent, and must be run after every `drizzle-kit
-- migrate`, like every scripts/grant-*.sql: CI and the deployer loop over them.
DO $$
DECLARE
  app_role text := current_setting('platvorm.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    RAISE EXCEPTION 'platvorm.app_role must be set, e.g. -c "set platvorm.app_role = ''platvorm_app''"';
  END IF;
  -- Who changed whose access : never rewritten or removed.
  IF to_regclass('public.access_change') IS NOT NULL THEN
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.access_change FROM %I', app_role);
  END IF;
END
$$;
