import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { business, employee, leaveRequest, leaveType } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import { fromLocal, localParts } from '../rules/zoned';
import { workedParts } from '../rules/interval';
import { hoursBasisOf, type HoursBasis } from '@/lib/people/hours-basis';
import { listWorkedIntervals } from '../../attendance/server/payroll-read';
import { listPublishedShifts } from './attendance-read';
import { leaveDaysIn, type LeaveType } from './leave';
import { holidayCalendar } from './payroll/holidays';
import { datesIn, holidaysKnown, type Interval } from './payroll/hours';

export type MonthLocationHours = { locationId: string; locationName: string; done: number; ahead: number };

export type MyMonthHours = {
  /** `YYYY-MM-01` in the tenant's zone; the caller formats the month name. */
  month: string;
  timeZone: string;
  /** Hours of published shifts this month already behind the employee, and still ahead. */
  done: number;
  ahead: number;
  /** Hours the month asks for, or null when there is no wish or minimum to go by. */
  target: number | null;
  locations: MonthLocationHours[];
};

/** One month of the employee's own report on Me (§4.4 "My reports"): `MyMonthHours` and what else the month held. */
export type MyMonthReport = MyMonthHours & {
  /** The month holding now: there is no later one to step to. */
  current: boolean;
  /** Hours of closed clock-ins inside the month; null when the employee clocked none there. */
  clocked: number | null;
  /**
   * Of the published and the clocked hours, those on the jurisdiction's
   * public holidays; null when the month has none, or its year is outside
   * the holiday table (no guess).
   */
  holidayHours: { scheduled: number; clocked: number | null } | null;
  /**
   * Approved leave inside the month by type, in `leaveDaysIn` days; types
   * without any are left out. Null days: holiday leave in a year outside the
   * holiday table, which cannot be counted.
   */
  leave: { type: LeaveType; days: number | null }[];
};

/**
 * The calendar month holding `now` in `timeZone`, or `monthsBack` months
 * before it, as half-open instants, and how many days it has. Local
 * midnights, so a DST change inside the month does not move either edge.
 */
export function monthBounds(now: Date, timeZone: string, monthsBack = 0) {
  const [year, month0] = localParts(now, timeZone).date.split('-').map(Number);
  const index = year * 12 + month0 - 1 - monthsBack;
  const y = Math.floor(index / 12);
  const m = index % 12 + 1;
  const month = `${y}-${String(m).padStart(2, '0')}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month, start: fromLocal(month, 0, timeZone), end: fromLocal(next, 0, timeZone), days };
}

/**
 * The month's hours target: the wish held inside the owner's limits (as the
 * generator does, ADR 0019), or the owner's minimum when there is no wish. A
 * weekly figure is scaled by the month's days ÷ 7 like the accounting window
 * (§3.4); a monthly one is the month's already (ADR 0045).
 */
export function monthTarget(
  e: { desired: number | null; min: number | null; max: number | null },
  days: number,
  basis: HoursBasis,
): number | null {
  let figure = e.desired ?? e.min;
  if (figure === null) return null;
  if (e.max !== null) figure = Math.min(figure, e.max);
  if (e.min !== null) figure = Math.max(figure, e.min);
  return basis === 'month' ? figure : Math.round((figure * days) / 7 * 10) / 10;
}

const hours = (seconds: unknown) => Math.round(Number(seconds ?? 0) / 360) / 10;

type Tenant = { timeZone: string; hoursBasis: string; jurisdiction: string };

const tenantOf = async (tx: Tx, businessId: string): Promise<Tenant> => (await tx
  .select({ timeZone: business.timeZone, hoursBasis: business.hoursBasis, jurisdiction: business.jurisdiction })
  .from(business).where(eq(business.id, businessId)).limit(1))[0];

/**
 * This calendar month's hours for the employee's home (§3.8): what the live
 * published schedule gives them, split at now, per location, against the
 * month's target. Same periods as `listMyShifts` — published and not replaced
 * by a later published version; drafts never reach an employee. A shift that
 * crosses a month edge counts only its part inside the month.
 */
export async function readMyMonthHours(
  request: OwnerRequest,
  now = new Date(),
): Promise<MyMonthHours | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) =>
    monthHours(tx, access, await tenantOf(tx, access.businessId), now, 0));
}

/** `readMyMonthHours` for the month `monthsBack` before now's; a past month's hours are all done. */
async function monthHours(
  tx: Tx,
  access: { businessId: string; employeeId: string },
  tenant: Tenant,
  now: Date,
  monthsBack: number,
): Promise<MyMonthHours> {
  const { timeZone } = tenant;
  const { month, start, end, days } = monthBounds(now, timeZone, monthsBack);
  const split = new Date(Math.min(Math.max(now.getTime(), start.getTime()), end.getTime()));

  const [wish] = await tx
    .select({ desired: employee.desiredWeeklyHours, min: employee.minWeeklyHours, max: employee.maxWeeklyHours })
    .from(employee)
    .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
    .limit(1);

  const before = sql`tstzrange(${start.toISOString()}::timestamptz, ${split.toISOString()}::timestamptz)`;
  const after = sql`tstzrange(${split.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz)`;
  // A planned unpaid break is not worked (ADR 0059). It sits in the middle of
  // the shift, where `rules/interval.ts` counts it, so a split at now or at
  // the month's edge takes it from the half it falls in.
  const length = sql`(upper(s.time_range) - lower(s.time_range))`;
  const pause = sql`least(make_interval(mins => s.break_minutes), ${length})`;
  const breakRange = sql`tstzrange(lower(s.time_range) + (${length} - ${pause}) / 2, lower(s.time_range) + (${length} + ${pause}) / 2)`;
  const worked = (window: typeof before) => sql`
    coalesce(extract(epoch from upper(s.time_range * ${window}) - lower(s.time_range * ${window})), 0)
    - coalesce(extract(epoch from upper(${breakRange} * ${window}) - lower(${breakRange} * ${window})), 0)`;
  const { rows } = await tx.execute(sql`
    select
      l.id as location_id,
      l.name as location_name,
      sum(${worked(before)}) as done,
      sum(${worked(after)}) as ahead
    from scheduling.shift_assignment a
    join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    join public.location l on l.id = s.location_id and l.business_id = s.business_id
    where a.business_id = ${access.businessId}
      and a.employee_id = ${access.employeeId}
      and p.status = 'published'
      and s.time_range && tstzrange(${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz)
      and not exists (
        select 1 from scheduling.schedule_period n
        where n.previous_version_id = p.id
          and n.business_id = p.business_id
          and n.status = 'published'
      )
    group by l.id, l.name
    order by l.name, l.id
  `);

  const locations = rows.map((row) => ({
    locationId: String(row.location_id), locationName: String(row.location_name), done: hours(row.done), ahead: hours(row.ahead),
  }));
  return {
    month,
    timeZone,
    done: hours(rows.reduce((sum, row) => sum + Number(row.done ?? 0), 0)),
    ahead: hours(rows.reduce((sum, row) => sum + Number(row.ahead ?? 0), 0)),
    target: wish ? monthTarget(wish, days, hoursBasisOf(tenant.hoursBasis)) : null,
    locations,
  };
}

/** Milliseconds of `a` inside `b`. */
const overlap = (a: Interval, b: Interval) =>
  Math.max(0, Math.min(a.end.getTime(), b.end.getTime()) - Math.max(a.start.getTime(), b.start.getTime()));

/**
 * One calendar month of the employee's own report (§4.4 "My reports"):
 * `YYYY-MM`, or this month when it is absent or later. Beside the published
 * hours of `readMyMonthHours`: the hours clocked, read through attendance's
 * published door, the hours of both on public holidays (local dates, as
 * payroll reads them), and approved leave days by type. Own data only, and
 * no pay: rates stay with the owner's payroll (payroll.md §3c.2).
 */
export async function readMyMonthReport(
  request: OwnerRequest,
  month?: string,
  now = new Date(),
): Promise<MyMonthReport | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const { businessId, employeeId } = access;

  return withTenantContext(businessId, async (tx) => {
    const tenant = await tenantOf(tx, businessId);
    const { timeZone } = tenant;
    const [year, month0] = localParts(now, timeZone).date.split('-').map(Number);
    const back = month ? Math.max(0, year * 12 + month0 - Number(month.slice(0, 4)) * 12 - Number(month.slice(5, 7))) : 0;
    const planned = await monthHours(tx, access, tenant, now, back);
    const { start, end, days } = monthBounds(now, timeZone, back);
    const window = { from: planned.month, to: `${planned.month.slice(0, 8)}${days}` };
    const calendar = holidayCalendar(tenant.jurisdiction);
    const known = calendar && holidaysKnown(calendar, window.from, window.to) ? calendar : null;

    const published = await listPublishedShifts(tx, businessId, { from: start, to: end, employeeId });
    // Worked parts: each shift less its planned unpaid break (ADR 0059).
    const breaks = new Map(published.length === 0 ? [] : (await tx.execute(sql`
      select id, break_minutes from scheduling.shift where business_id = ${businessId} and id = any(${sql.param(published.map((shift) => shift.shiftId))}::uuid[])
    `)).rows.map((row) => [String(row.id), Number(row.break_minutes)]));
    const scheduled = published.flatMap((shift) => workedParts({
      start: new Date(shift.startsAt), end: new Date(shift.endsAt), breakMinutes: breaks.get(shift.shiftId),
    }));
    const worked = await listWorkedIntervals(tx, businessId, { from: start, to: end, employeeId });
    const holidays = known ? datesIn(window.from, window.to).filter(known.isPublicHoliday)
      .map((date) => ({ start: fromLocal(date, 0, timeZone), end: fromLocal(date, 24 * 60, timeZone) })) : [];
    const within = (intervals: Interval[], spans: Interval[]) =>
      hours(intervals.reduce((sum, i) => sum + spans.reduce((part, span) => part + overlap(i, span), 0), 0) / 1000);
    const clocked = worked.length === 0 ? null : within(worked, [{ start, end }]);

    const approved = await tx
      .select({ type: leaveRequest.type, startDate: leaveRequest.startDate, endDate: leaveRequest.endDate })
      .from(leaveRequest)
      .where(and(
        eq(leaveRequest.businessId, businessId),
        eq(leaveRequest.employeeId, employeeId),
        eq(leaveRequest.status, 'approved'),
        lte(leaveRequest.startDate, window.to),
        gte(leaveRequest.endDate, window.from),
      ));
    const leave = leaveType.enumValues.flatMap((type): MyMonthReport['leave'] => {
      const own = approved.filter((row) => row.type === type);
      if (type === 'holiday' && own.length > 0 && !known) return [{ type, days: null }];
      const count = own.reduce((sum, row) => sum + leaveDaysIn(row, window, (date) => known?.isPublicHoliday(date) ?? false), 0);
      return count > 0 ? [{ type, days: count }] : [];
    });

    return {
      ...planned,
      current: back === 0,
      clocked,
      holidayHours: holidays.length === 0 ? null : {
        scheduled: within(scheduled, holidays),
        clocked: clocked === null ? null : within(worked, holidays),
      },
      leave,
    };
  });
}
