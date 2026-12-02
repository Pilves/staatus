-- M55-WP71: date-specific staffing demand and undo snapshots.
CREATE TABLE IF NOT EXISTS scheduling.staffing_day_override (
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  date date NOT NULL,
  role_id uuid NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  headcount integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staffing_day_override_business_id_location_id_date_role_id_start_time_end_time_pk PRIMARY KEY (business_id, location_id, date, role_id, start_time, end_time),
  CONSTRAINT staffing_day_override_headcount_ck CHECK (headcount BETWEEN 0 AND 999),
  CONSTRAINT staffing_day_override_times_ck CHECK (end_time > start_time),
  CONSTRAINT staffing_day_override_business_id_business_id_fk FOREIGN KEY (business_id) REFERENCES public.business(id) ON DELETE CASCADE,
  CONSTRAINT staffing_day_override_location_fk FOREIGN KEY (location_id, business_id) REFERENCES public.location(id, business_id) ON DELETE CASCADE,
  CONSTRAINT staffing_day_override_role_fk FOREIGN KEY (role_id, business_id) REFERENCES public.role(id, business_id) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE scheduling.calendar_history ADD COLUMN IF NOT EXISTS needs jsonb;
--> statement-breakpoint
ALTER TABLE scheduling.staffing_day_override ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE scheduling.staffing_day_override FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON scheduling.staffing_day_override;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON scheduling.staffing_day_override USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid) WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
