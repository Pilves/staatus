-- Null means one calendar month. Convert the former four-week default once;
-- custom week lengths remain unchanged. Tenant writes retain the RLS context.
DO $$
DECLARE tenant RECORD;
BEGIN
 IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.location'::regclass
            AND attname = 'accounting_period_weeks' AND attnotnull) THEN
  ALTER TABLE public.location ALTER COLUMN accounting_period_weeks DROP NOT NULL;
  ALTER TABLE public.location ALTER COLUMN accounting_period_weeks DROP DEFAULT;
  FOR tenant IN SELECT id FROM public.business LOOP
   PERFORM set_config('app.current_business_id', tenant.id::text, true);
   UPDATE public.location SET accounting_period_weeks = NULL
    WHERE business_id = tenant.id AND accounting_period_weeks = 4;
  END LOOP;
  PERFORM set_config('app.current_business_id', '', true);
 END IF;
END $$;
