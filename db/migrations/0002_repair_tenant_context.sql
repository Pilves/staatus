-- Existing databases may have applied 0000 before its empty-context fix.
-- A forward migration is required; editing the old file cannot update them.
DO $$
DECLARE
  tbl text;
  predicate text :=
    'business_id = nullif(current_setting(''app.current_business_id'', true), '''')::uuid';
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'location', 'employee', 'role', 'membership',
    'user_locations', 'employee_location', 'employee_role', 'business_modules'
  ] LOOP
    EXECUTE format(
      'ALTER POLICY tenant_isolation ON public.%I USING (%s) WITH CHECK (%s)',
      tbl, predicate, predicate
    );
  END LOOP;
END $$;
