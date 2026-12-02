-- M55-WP24 / ADR 0051. Dated location choices preserve all current periods.
CREATE TABLE IF NOT EXISTS public.paid_hours_source (
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  effective_from date NOT NULL,
  source varchar(9) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paid_hours_source_business_id_location_id_effective_from_pk PRIMARY KEY (business_id, location_id, effective_from),
  CONSTRAINT paid_hours_source_business_id_business_id_fk FOREIGN KEY (business_id) REFERENCES public.business(id) ON DELETE CASCADE,
  CONSTRAINT paid_hours_source_location_fk FOREIGN KEY (location_id, business_id) REFERENCES public.location(id, business_id) ON DELETE CASCADE,
  CONSTRAINT paid_hours_source_value_ck CHECK (source IN ('schedule', 'clock-ins'))
);
--> statement-breakpoint
ALTER TABLE scheduling.payroll_period ADD COLUMN IF NOT EXISTS paid_hours_sources jsonb;
--> statement-breakpoint
-- Migrators do not bypass FORCE RLS. Match the active-access contract under
-- each tenant context and restore the caller's context, including on replay.
DO $$
DECLARE tenant record; previous_context text := current_setting('app.current_business_id', true);
BEGIN
  FOR tenant IN SELECT id FROM public.business LOOP
    PERFORM set_config('app.current_business_id', tenant.id::text, true);
    INSERT INTO public.paid_hours_source (business_id, location_id, effective_from, source)
    SELECT l.business_id, l.id, DATE '0001-01-01',
      CASE WHEN EXISTS (SELECT 1 FROM public.business_modules m WHERE m.business_id = l.business_id AND m.module_name = 'attendance' AND (m.valid_until IS NULL OR m.valid_until > now()))
        OR EXISTS (SELECT 1 FROM public.module_entitlement e WHERE e.business_id = l.business_id AND e.module_name = 'attendance' AND e.source = 'stripe' AND e.valid_until > now())
      THEN 'clock-ins' ELSE 'schedule' END
    FROM public.location l WHERE l.business_id = tenant.id
    ON CONFLICT DO NOTHING;
    -- Reopening never clears this source snapshot. Replay never overwrites it.
    UPDATE scheduling.payroll_period p SET paid_hours_sources = (
      SELECT jsonb_object_agg(h.location_id::text, h.source)
      FROM public.paid_hours_source h
      WHERE h.business_id = p.business_id AND h.effective_from = DATE '0001-01-01'
    ) WHERE p.business_id = tenant.id AND paid_hours_sources IS NULL
      AND (exported_at IS NOT NULL OR closed_at IS NOT NULL);
  END LOOP;
  PERFORM set_config('app.current_business_id', coalesce(previous_context, ''), true);
END $$;
--> statement-breakpoint
ALTER TABLE public.paid_hours_source ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.paid_hours_source FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON public.paid_hours_source;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.paid_hours_source
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
