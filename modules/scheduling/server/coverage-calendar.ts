import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import type { DashboardStatus } from './dashboard';
import { hhmm } from './grid';
import { personName } from '../../../lib/people/person-name';
import { fromLocal, localParts } from '../rules/zoned';
import { dayNeeds } from './calendar-demand';
import { publishedSourceOf } from './cover';

/**
 * The coverage calendar's read (the project documentation §3.9,
 * "Coverage calendar"): for every managed location and every local day in a
 * range, which shifts exist, who is on them, and where a staffing target is
 * still short with no open shift behind it. The page folds this into green
 * (covered) and red (short) days with `coverage-view.ts`; nothing here decides
 * a colour.
 *
 * Periods are picked as the dashboard picks them: published and draft, but a
 * published period whose next version is a draft is read from that draft,
 * which starts as its copy (§3.1), so no shift or shortfall counts twice.
 *
 * Scope is the one `locationIds` list, exactly as in `dashboard.ts`: every
 * location for an owner, the caller's `user_locations` for a manager.
 */

export type CoveragePeriod = {
  locationId: string;
  startDate: string;
  endDate: string;
  status: DashboardStatus;
};

export type CoverageShift = {
  id: string;
  periodId: string;
  status: DashboardStatus;
  locationId: string;
  /** Local date the shift starts on, `YYYY-MM-DD`. */
  date: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  roleName: string;
  /**
   * Null when nobody is assigned, or when the holder was erased before the
   * shift started: erasure leaves a published version as it is (ADR 0027), so
   * that shift is read as open rather than covered and `needsReassigning` says why.
   */
  employeeName: string | null;
  needsReassigning?: boolean;
  /**
   * No published shift stands behind it (`publishedSourceOf`): the draft
   * added it, or nothing was ever published. Ask to cover has nothing to name.
   */
  noPublishedSource?: true;
};

/** A staffing-target window short of people its open shifts do not account for (D2). */
export type CoverageShortfall = {
  periodId: string;
  status: DashboardStatus;
  locationId: string;
  date: string;
  startTime: string;
  endTime: string;
  roleId: string;
  roleName: string;
  missing: number;
};

export type CoverageCalendar = {
  /** Today in the tenant's zone, `YYYY-MM-DD`. */
  today: string;
  timeZone: string;
  locations: { id: string; name: string }[];
  periods: CoveragePeriod[];
  shifts: CoverageShift[];
  shortfalls: CoverageShortfall[];
};

export type CoverageCalendarError = OwnerAccessError | 'invalid_range';

/** Six calendar weeks: the most a month view ever shows. */
export const MAX_RANGE_DAYS = 42;

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (value: string) =>
  datePattern.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function slot(startsAt: unknown, endsAt: unknown, timeZone: string) {
  const start = localParts(new Date(Number(startsAt) * 1000), timeZone);
  const end = localParts(new Date(Number(endsAt) * 1000), timeZone);
  return { date: start.date, startTime: hhmm(start.minutes), endTime: hhmm(end.minutes), endsNextDay: end.date !== start.date };
}

/**
 * Everything the calendar shows for `from`..`to` (inclusive local dates), in
 * one tenant transaction. `businessId` comes from `tenantStaffAccess`, and every
 * statement carries its own `business_id` predicate besides running under
 * `withTenantContext`, so RLS is the backstop rather than the only guard.
 */
export async function getCoverageCalendar(
  request: OwnerRequest,
  range: { from: string; to: string },
): Promise<{ calendar: CoverageCalendar } | { error: CoverageCalendarError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const { from, to } = range;
  if (!validDate(from) || !validDate(to) || to < from
    || (Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) {
    return { error: 'invalid_range' };
  }
  const { businessId } = access;

  return withTenantContext(businessId, async (tx) => {
    const meta = await tx.execute(sql`
      select b.time_zone, l.id as location_id, l.name as location_name
      from public.business b
      left join public.location l on l.business_id = b.id
      where b.id = ${businessId}
      order by l.name, l.id
    `);
    if (meta.rows.length === 0) return { error: 'not_found' as CoverageCalendarError };

    const timeZone = String(meta.rows[0].time_zone);
    const today = localParts(new Date(), timeZone).date;
    const locations = meta.rows
      .filter((row) => row.location_id !== null)
      .map((row) => ({ id: String(row.location_id), name: String(row.location_name) }))
      .filter((row) => inLocationScope(access, row.id));
    const empty: CoverageCalendar = { today, timeZone, locations, periods: [], shifts: [], shortfalls: [] };
    if (locations.length === 0) return { calendar: empty };

    // `sql.param`, not a bare array: see dashboard.ts.
    const ids = sql`${sql.param(locations.map((l) => l.id))}::uuid[]`;
    const rangeStart = fromLocal(from, 0, timeZone).toISOString();
    const rangeEnd = fromLocal(nextDay(to), 0, timeZone).toISOString();
    // The one period rule every statement below shares.
    const shown = sql`
      p.business_id = ${businessId}
      and p.location_id = any(${ids})
      and p.status in ('published', 'draft')
      and not exists (
        select 1 from scheduling.schedule_period n
        where n.previous_version_id = p.id and n.business_id = p.business_id and n.status = 'draft'
      )
    `;

    const periodRows = await tx.execute(sql`
      select p.location_id, p.status::text as status,
        to_char(p.start_date, 'YYYY-MM-DD') as start_date, to_char(p.end_date, 'YYYY-MM-DD') as end_date
      from scheduling.schedule_period p
      where ${shown} and p.start_date <= ${to}::date and p.end_date >= ${from}::date
      order by p.start_date, p.location_id
    `);

    const shiftRows = await tx.execute(sql`
      select
        s.id, s.period_id, p.status::text as status, s.location_id, r.name as role_name,
        ${publishedSourceOf(sql`s.id`)} is null as no_published_source,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        a.employee_id, e.first_name, e.last_name,
        (e.erased_at is not null and lower(s.time_range) > now()) as holder_erased
      from scheduling.shift s
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e on e.id = a.employee_id and e.business_id = s.business_id
      where s.business_id = ${businessId}
        and s.location_id = any(${ids})
        and ${shown}
        and lower(s.time_range) >= ${rangeStart}::timestamptz
        and lower(s.time_range) < ${rangeEnd}::timestamptz
      order by lower(s.time_range), r.name, s.id
    `);

    // Demand is rebuilt as `generator/materialise.ts` builds it, as the
    // dashboard's coverage read does, but over the calendar's range and for
    // drafts too: a draft nobody has generated yet is exactly a week that
    // still needs people.
    const shortRows = await tx.execute(sql`
      with period as (
        select p.id, p.location_id, p.start_date, p.end_date, p.status::text as status
        from scheduling.schedule_period p
        where ${shown} and p.start_date <= ${to}::date and p.end_date >= ${from}::date
      ),
      days as (
        select period.id as period_id, period.location_id, d::date as day
        from period
        cross join lateral generate_series(
          greatest(period.start_date, ${from}::date)::timestamp,
          least(period.end_date, ${to}::date)::timestamp,
          interval '1 day'
        ) d
      ),
      ${dayNeeds(businessId)},
      demand as (
        select
          t.period_id, t.location_id, t.role_id,
          tstzrange(
            (t.day + t.start_time)::timestamp at time zone ${timeZone},
            (t.day + t.end_time)::timestamp at time zone ${timeZone},
            '[)'
          ) as time_range,
          t.headcount as required
        from effective_needs t
      ),
      staffed as (
        select s.period_id, s.role_id, s.time_range, count(*)::int as n
        from scheduling.shift s
        where s.business_id = ${businessId} and s.period_id in (select id from period)
        group by 1, 2, 3
      )
      select
        d.period_id, (select status from period where period.id = d.period_id) as status,
        d.location_id, d.role_id, r.name as role_name,
        extract(epoch from lower(d.time_range)) as starts_at,
        extract(epoch from upper(d.time_range)) as ends_at,
        d.required - coalesce(st.n, 0) as missing
      from demand d
      join public.role r on r.id = d.role_id and r.business_id = ${businessId}
      left join staffed st
        on st.period_id = d.period_id and st.role_id = d.role_id and st.time_range = d.time_range
      where coalesce(st.n, 0) < d.required
      order by lower(d.time_range), r.name
    `);

    return {
      calendar: {
        today,
        timeZone,
        locations,
        periods: periodRows.rows.map((row) => ({
          locationId: String(row.location_id),
          startDate: String(row.start_date),
          endDate: String(row.end_date),
          status: String(row.status) as DashboardStatus,
        })),
        shifts: shiftRows.rows.map((row): CoverageShift => {
          const at = slot(row.starts_at, row.ends_at, timeZone);
          return {
            id: String(row.id),
            periodId: String(row.period_id),
            status: String(row.status) as DashboardStatus,
            locationId: String(row.location_id),
            date: at.date,
            startTime: at.startTime,
            endTime: at.endTime,
            endsNextDay: at.endsNextDay,
            roleName: String(row.role_name),
            employeeName: row.employee_id === null || row.holder_erased === true ? null
              : personName({ firstName: String(row.first_name), lastName: String(row.last_name) }),
            ...(row.holder_erased === true && { needsReassigning: true }),
            ...(row.no_published_source === true && { noPublishedSource: true as const }),
          };
        }),
        shortfalls: shortRows.rows.map((row): CoverageShortfall => {
          const at = slot(row.starts_at, row.ends_at, timeZone);
          return {
            periodId: String(row.period_id),
            status: String(row.status) as DashboardStatus,
            locationId: String(row.location_id),
            date: at.date,
            startTime: at.startTime,
            endTime: at.endTime,
            roleId: String(row.role_id),
            roleName: String(row.role_name),
            missing: Number(row.missing),
          };
        }),
      },
    };
  });
}
