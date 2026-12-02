CREATE TABLE IF NOT EXISTS scheduling.calendar_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.business(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
  steps jsonb NOT NULL,
  applied boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS calendar_history_business_id_idx ON scheduling.calendar_history (business_id);--> statement-breakpoint
ALTER TABLE scheduling.calendar_history ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE scheduling.calendar_history FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON scheduling.calendar_history;--> statement-breakpoint
CREATE POLICY tenant_isolation ON scheduling.calendar_history
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
