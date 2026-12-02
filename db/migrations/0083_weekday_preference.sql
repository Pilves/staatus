CREATE TABLE IF NOT EXISTS scheduling.weekday_preference (
  business_id uuid NOT NULL REFERENCES public.business(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  weekday smallint NOT NULL,
  choice text NOT NULL,
  CONSTRAINT weekday_preference_employee_id_weekday_pk PRIMARY KEY (employee_id, weekday),
  CONSTRAINT weekday_preference_weekday_ck CHECK (weekday BETWEEN 1 AND 7),
  CONSTRAINT weekday_preference_choice_ck CHECK (choice IN ('want', 'cannot')),
  CONSTRAINT weekday_preference_employee_fk FOREIGN KEY (employee_id, business_id) REFERENCES public.employee(id, business_id) ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS weekday_preference_business_id_idx ON scheduling.weekday_preference (business_id);--> statement-breakpoint
ALTER TABLE scheduling.weekday_preference ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE scheduling.weekday_preference FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON scheduling.weekday_preference;--> statement-breakpoint
CREATE POLICY tenant_isolation ON scheduling.weekday_preference
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
