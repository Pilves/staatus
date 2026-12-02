-- Initialize existing roles only when adding the column: replay must never
-- replace a tenant's chosen order.
DO $$ DECLARE tenant record; previous_tenant text := current_setting('app.current_business_id', true); BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'role' AND column_name = 'position'
  ) THEN
    ALTER TABLE public.role ADD COLUMN position integer NOT NULL DEFAULT 0;
    FOR tenant IN SELECT id FROM public.business LOOP
      PERFORM set_config('app.current_business_id', tenant.id::text, true);
      WITH ordered AS (
        SELECT id, row_number() OVER (ORDER BY lower(name), name, id) - 1 AS position
        FROM public.role WHERE business_id = tenant.id
      )
      UPDATE public.role AS r SET position = ordered.position FROM ordered WHERE r.id = ordered.id AND r.business_id = tenant.id;
    END LOOP;
    PERFORM set_config('app.current_business_id', coalesce(previous_tenant, ''), true);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.employee_role ADD COLUMN IF NOT EXISTS is_main boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS employee_role_one_main_uq ON public.employee_role (business_id, employee_id) WHERE is_main;
