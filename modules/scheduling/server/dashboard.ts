import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { hhmm } from './grid';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import { getJurisdictionRules } from '../rules/jurisdiction';
import { hoursBasisOf, perWeek } from '@/lib/people/hours-basis';
import { accountingCapHours } from '../rules/minor';
import { localParts } from '../rules/zoned';

/**
 * The manager dashboard's reads (the project documentation §3.9) beside
 * the coverage calendar (`coverage-calendar.ts`), which answers who works when
 * and where people are missing. This read answers who is outside their
 * contracted hours this period, and names the published shifts a pending leave
 * would empty.
 *
 * Sits beside `overview.ts` rather than extending it: that read answers "which
 * workspace is this and is scheduling on", which every tenant surface needs and
 * this one does not.
 *
 * Every query is keyed by an explicit list of location ids: every location of
 * the business for an owner, and the caller's `user_locations` for a location
 * manager (§3.6). That one list is the only place the scope is applied, so no
 * query below can be widened by forgetting it.
 *
 * "Current" always means a period whose dates contain today in the
 * tenant's zone. `superseded` periods are excluded by the status predicate,
 * so a retired published version never contributes.
 */

/** A period's status as the dashboard labels it; never colour alone (§4.3). */
export type DashboardStatus = 'published' | 'draft';

/** Over-min and over-max are the only two the summary flags (§3.9). */
export type HoursStatus = 'under' | 'over' | 'ok';

export type EmployeeHours = {
  employeeId: string;
  name: string;
  scheduledHours: number;
  /** The weekly contract scaled to the window below; null when unset. */
  minHours: number | null;
  maxHours: number | null;
  status: HoursStatus;
};

export type LocationHours = { locationId: string; locationName: string; scheduledHours: number };

export type HoursSummary = {
  /** Null when no location has a current period; both lists are then empty. */
  startDate: string | null;
  endDate: string | null;
  /** What `min_weekly_hours` / `max_weekly_hours` were multiplied by. */
  weeks: number;
  employees: EmployeeHours[];
  locations: LocationHours[];
};

export type ManagerDashboard = {
  /** Today in the tenant's zone, `YYYY-MM-DD`. */
  date: string;
  timeZone: string;
  /** The locations in the caller's scope; every query below is keyed by these ids. */
  locations: { id: string; name: string }[];
  hours: HoursSummary;
};

export type ManagerDashboardError = OwnerAccessError;

const hours = (value: unknown) => Math.round(Number(value) * 10) / 10;

/** Local date, start and end labels for an absolute window. */
function slot(startsAt: unknown, endsAt: unknown, timeZone: string) {
  const start = localParts(new Date(Number(startsAt) * 1000), timeZone);
  const end = localParts(new Date(Number(endsAt) * 1000), timeZone);
  return {
    date: start.date,
    startTime: hhmm(start.minutes),
    endTime: hhmm(end.minutes),
    endsNextDay: end.date !== start.date,
  };
}

/**
 * Everything the manager dashboard renders, in one tenant transaction.
 *
 * `businessId` comes from `tenantStaffAccess`, never from the URL or a header,
 * and every statement carries its own `business_id` predicate besides running
 * under `withTenantContext`, so RLS is the backstop rather than the only guard.
 */
export async function getManagerDashboard(
  request: OwnerRequest,
): Promise<{ dashboard: ManagerDashboard } | { error: ManagerDashboardError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const { businessId } = access;

  return withTenantContext(businessId, async (tx) => {
    const meta = await tx.execute(sql`
      select b.time_zone, b.jurisdiction, b.hours_basis, l.id as location_id, l.name as location_name
      from public.business b
      left join public.location l on l.business_id = b.id
      where b.id = ${businessId}
      order by l.name, l.id
    `);
    if (meta.rows.length === 0) return { error: 'not_found' as ManagerDashboardError };

    const rules = getJurisdictionRules(String(meta.rows[0].jurisdiction));
    const timeZone = String(meta.rows[0].time_zone);
    // A monthly limit reads as an average month's worth a week (ADR 0045):
    // the span is the current periods, not a calendar month.
    const hoursBasis = hoursBasisOf(meta.rows[0].hours_basis);
    const locations = meta.rows
      .filter((row) => row.location_id !== null)
      .map((row) => ({ id: String(row.location_id), name: String(row.location_name) }))
      .filter((row) => inLocationScope(access, row.id));
    const locationIds = locations.map((l) => l.id);

    // Today is the local calendar day in the tenant's zone — the same zone
    // the shifts were materialised in; comparing UTC dates would be a day off
    // around midnight.
    const date = localParts(new Date(), timeZone).date;

    const empty: ManagerDashboard = {
      date,
      timeZone,
      locations,
      hours: { startDate: null, endDate: null, weeks: 0, employees: [], locations: [] },
    };
    if (locationIds.length === 0) return { dashboard: empty };

    // `sql.param` and not a bare array: the template would otherwise spread the
    // list into one placeholder per id, which stops being an array the moment
    // there is exactly one location.
    const ids = sql`${sql.param(locationIds)}::uuid[]`;

    // --- Labour hours ------------------------------------------------------
    // One current period per location — the published one, or the newest draft
    // when nothing is published yet. Counting a draft *and* the published
    // version it would replace would book every hour of that location twice.
    //
    // `min_weekly_hours` / `max_weekly_hours` are weekly, the period is not, so
    // the bounds are scaled by the window's length in weeks. The window is the
    // union of the periods counted, which is one shared window whenever the
    // locations share an accounting period — and it is printed on the surface,
    // so the multiplier is never implied.
    const hoursRows = await tx.execute(sql`
      with period as (
        select distinct on (p.location_id) p.id, p.location_id, p.start_date, p.end_date
        from scheduling.schedule_period p
        where p.business_id = ${businessId}
          and p.location_id = any(${ids})
          and p.status in ('published', 'draft')
          and ${date}::date between p.start_date and p.end_date
        order by p.location_id, (p.status = 'published') desc, p.version desc
      ),
      worked as (
        select
          a.employee_id, period.location_id,
          -- Working hours: a planned unpaid break is not worked (ADR 0059).
          sum(greatest(extract(epoch from (upper(s.time_range) - lower(s.time_range))) - s.break_minutes * 60, 0)) / 3600.0 as scheduled
        from period
        join scheduling.shift s on s.period_id = period.id and s.business_id = ${businessId}
        join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
        group by 1, 2
      ),
      -- Somebody rostered nowhere this period is exactly the under-min case the
      -- summary exists to catch, so the roster comes from the location links,
      -- not from the hours.
      roster as (
        select distinct el.employee_id
        from public.employee_location el
        join period on period.location_id = el.location_id
        where el.business_id = ${businessId}
        union
        select employee_id from worked
      ),
      span as (
        select
          to_char(min(start_date), 'YYYY-MM-DD') as start_date,
          to_char(max(end_date), 'YYYY-MM-DD') as end_date,
          (max(end_date) - min(start_date) + 1) / 7.0 as weeks
        from period
      )
      select
        (select start_date from span) as span_start,
        (select end_date from span) as span_end,
        (select weeks from span) as weeks,
        e.id as employee_id, e.first_name, e.last_name,
        e.min_weekly_hours, e.max_weekly_hours, e.is_minor, e.date_of_birth, e.compulsory_education,
        coalesce((select sum(scheduled) from worked w where w.employee_id = e.id), 0) as scheduled
      from roster
      -- An erased person (§2.5) has no hours left to plan, so no warning about them.
      join public.employee e on e.id = roster.employee_id and e.business_id = ${businessId} and e.erased_at is null
      order by e.last_name, e.first_name, e.id
    `);

    const locationRows = await tx.execute(sql`
      with period as (
        select distinct on (p.location_id) p.id, p.location_id
        from scheduling.schedule_period p
        where p.business_id = ${businessId}
          and p.location_id = any(${ids})
          and p.status in ('published', 'draft')
          and ${date}::date between p.start_date and p.end_date
        order by p.location_id, (p.status = 'published') desc, p.version desc
      )
      -- Assigned hours only, and through a conditional sum rather than a WHERE
      -- clause: a location whose current period has nobody on it still belongs
      -- in the summary, reading zero.
      -- A shift not yet started whose holder was erased is open (ADR 0027), so it books no hours.
      select
        l.id, l.name,
        coalesce(sum(
          case when a.employee_id is not null and not (e.erased_at is not null and lower(s.time_range) > now())
            then greatest(extract(epoch from (upper(s.time_range) - lower(s.time_range))) - s.break_minutes * 60, 0)
          end
        ) / 3600.0, 0) as scheduled
      from period
      join public.location l on l.id = period.location_id and l.business_id = ${businessId}
      left join scheduling.shift s on s.period_id = period.id and s.business_id = ${businessId}
      left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e on e.id = a.employee_id and e.business_id = a.business_id
      group by l.id, l.name
      order by l.name, l.id
    `);

    const weeks = hoursRows.rows.length === 0 ? 0 : Number(hoursRows.rows[0].weeks);
    const spanDates: string[] = [];
    if (hoursRows.rows.length > 0) {
      const last = Date.parse(`${hoursRows.rows[0].span_end}T00:00:00Z`);
      for (let at = Date.parse(`${hoursRows.rows[0].span_start}T00:00:00Z`); at <= last; at += 86_400_000) {
        spanDates.push(new Date(at).toISOString().slice(0, 10));
      }
    }
    const hoursSummary: HoursSummary = {
      startDate: hoursRows.rows.length === 0 ? null : String(hoursRows.rows[0].span_start),
      endDate: hoursRows.rows.length === 0 ? null : String(hoursRows.rows[0].span_end),
      weeks: Math.round(weeks * 100) / 100,
      employees: hoursRows.rows.map((row): EmployeeHours => {
        const scheduled = hours(row.scheduled);
        // A minor's bracket lowers the agreed maximum (§43), as the compliance report shows it.
        const cap = accountingCapHours({
          isMinor: Boolean(row.is_minor),
          dateOfBirth: row.date_of_birth === null ? null : String(row.date_of_birth),
          compulsoryEducation: Boolean(row.compulsory_education),
          maxWeeklyHours: perWeek(row.max_weekly_hours === null ? null : Number(row.max_weekly_hours), hoursBasis),
        }, rules, spanDates, timeZone);
        const max = cap === null ? null : hours(cap);
        // A target above what the law allows cannot be met; the cap is then the target.
        const weeklyMin = perWeek(row.min_weekly_hours === null ? null : Number(row.min_weekly_hours), hoursBasis);
        const target = weeklyMin === null ? null : hours(weeklyMin * weeks);
        const min = target !== null && max !== null ? Math.min(target, max) : target;
        return {
          employeeId: String(row.employee_id),
          name: `${row.first_name} ${row.last_name}`,
          scheduledHours: scheduled,
          minHours: min,
          maxHours: max,
          status: max !== null && scheduled > max ? 'over' : min !== null && scheduled < min ? 'under' : 'ok',
        };
      }),
      locations: locationRows.rows.map((row): LocationHours => ({
        locationId: String(row.id),
        locationName: String(row.name),
        scheduledHours: hours(row.scheduled),
      })),
    };

    return { dashboard: { date, timeZone, locations, hours: hoursSummary } };
  });
}

/** A published shift a pending leave request would take its employee away from. */
export type LeaveOverlap = {
  shiftId: string;
  locationId: string;
  date: string;
  startTime: string;
  endTime: string;
  roleName: string;
};

/**
 * For each pending leave request, the published shifts its employee holds on
 * those dates, so the manager sees the consequence before deciding.
 * Approving never edits a published version (§3.1); the answer is a swap or
 * the next version, so the card names the shifts rather than changing them.
 *
 * Read-only, `tenantStaffAccess`, and scoped to the caller's locations like
 * every read above: a manager sees overlaps at their own locations only.
 */
export async function getLeaveOverlaps(
  request: OwnerRequest,
  leaves: { id: string; employeeId: string; startDate: string; endDate: string }[],
): Promise<{ overlaps: Record<string, LeaveOverlap[]> } | { error: ManagerDashboardError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const { businessId } = access;
  if (leaves.length === 0) return { overlaps: {} };

  return withTenantContext(businessId, async (tx) => {
    const meta = await tx.execute(sql`select time_zone from public.business where id = ${businessId}`);
    if (meta.rows.length === 0) return { error: 'not_found' as ManagerDashboardError };
    const timeZone = String(meta.rows[0].time_zone);
    const overlaps: Record<string, LeaveOverlap[]> = {};
    // One query per request: the queue is a handful, and each carries its own
    // employee and date range.
    for (const leave of leaves) {
      const rows = await tx.execute(sql`
        select
          s.id, s.location_id, r.name as role_name,
          extract(epoch from lower(s.time_range)) as starts_at,
          extract(epoch from upper(s.time_range)) as ends_at
        from scheduling.shift s
        join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
        join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
        join public.role r on r.id = s.role_id and r.business_id = s.business_id
        where s.business_id = ${businessId}
          and p.status = 'published'
          and a.employee_id = ${leave.employeeId}
          and s.time_range && tstzrange(
            ${leave.startDate}::date::timestamp at time zone ${timeZone},
            (${leave.endDate}::date + 1)::timestamp at time zone ${timeZone},
            '[)'
          )
        order by lower(s.time_range), s.id
      `);
      overlaps[leave.id] = rows.rows
        .filter((row) => inLocationScope(access, String(row.location_id)))
        .map((row) => {
          const at = slot(row.starts_at, row.ends_at, timeZone);
          return { shiftId: String(row.id), locationId: String(row.location_id), date: at.date, startTime: at.startTime, endTime: at.endTime, roleName: String(row.role_name) };
        });
    }
    return { overlaps };
  });
}
