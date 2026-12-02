-- ADR 0041. One row per location accounting period as payroll lists it: when
-- the owner first downloaded its export and whether it is closed. A closed
-- period refuses time entry corrections inside it; reopening clears
-- `closed_at`. Hand-written and idempotent per ADR 0013.
CREATE TABLE IF NOT EXISTS "scheduling"."payroll_period" (
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"exported_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by_user_id" uuid,
	CONSTRAINT "payroll_period_business_id_location_id_period_from_period_to_pk" PRIMARY KEY("business_id","location_id","period_from","period_to"),
	CONSTRAINT "payroll_period_dates_ck" CHECK ("scheduling"."payroll_period"."period_from" <= "scheduling"."payroll_period"."period_to"),
	CONSTRAINT "payroll_period_closed_by_ck" CHECK ("scheduling"."payroll_period"."closed_by_user_id" is null or "scheduling"."payroll_period"."closed_at" is not null)
);
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."payroll_period" ADD CONSTRAINT "payroll_period_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."payroll_period" ADD CONSTRAINT "payroll_period_closed_by_user_id_user_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
ALTER TABLE "scheduling"."payroll_period" ADD CONSTRAINT "payroll_period_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE scheduling.payroll_period ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduling.payroll_period FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON scheduling.payroll_period;
CREATE POLICY tenant_isolation ON scheduling.payroll_period
USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
-- Every period that has already ended counts as closed, or the history
-- before this table would hold the time zone lock (ADR 0037) forever. The
-- periods are the ones payroll lists: each published, current schedule
-- period read as the location's accounting window ending on its last day
-- (ADR 0023; PostgreSQL clamps the month like `accountingDates`). "Ended" is
-- judged on the tenant's own calendar. A period someone is still clocked into
-- stays open, as the owner's close would refuse it. Per tenant, with its RLS
-- context, like 0039.
DO $$
DECLARE tenant RECORD;
BEGIN
 FOR tenant IN SELECT id, time_zone FROM public.business LOOP
  PERFORM set_config('app.current_business_id', tenant.id::text, true);
  INSERT INTO scheduling.payroll_period (business_id, location_id, period_from, period_to, closed_at)
  SELECT DISTINCT w.business_id, w.location_id, w.period_from, w.period_to, now()
  FROM (
    SELECT p.business_id, p.location_id, p.end_date AS period_to,
      ((p.end_date + 1) - coalesce(make_interval(weeks => l.accounting_period_weeks), interval '1 month'))::date AS period_from
    FROM scheduling.schedule_period p
    JOIN public.location l ON l.id = p.location_id AND l.business_id = p.business_id
    WHERE p.business_id = tenant.id AND p.status = 'published'
      AND NOT EXISTS (
        SELECT 1 FROM scheduling.schedule_period n
        WHERE n.previous_version_id = p.id AND n.business_id = p.business_id AND n.status = 'published'
      )
  ) w
  WHERE w.period_to < (now() AT TIME ZONE tenant.time_zone)::date
    AND NOT EXISTS (
      SELECT 1 FROM attendance.time_entry e
      WHERE e.business_id = w.business_id AND e.location_id = w.location_id AND e.status = 'open'
        AND e.clocked_in_at < ((w.period_to + 1)::timestamp AT TIME ZONE tenant.time_zone)
    )
  ON CONFLICT DO NOTHING;
 END LOOP;
 PERFORM set_config('app.current_business_id', '', true);
END $$;
