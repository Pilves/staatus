import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import {
  locationScopeSql,
  tenantStaffAccess,
  inLocationScope,
  type OwnerAccessError,
  type OwnerRequest,
  type TenantStaffAccess,
} from '../../../lib/auth/tenant-access';
import { listPublishedShifts, tenantTimeZone } from '../../scheduling/server/attendance-read';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import { fromLocal } from '../../scheduling/rules/zoned';
import type { Tx } from '../../../db/tx';
import { DAY_MS } from '../../../lib/dates';
import { requireAttendanceCore, requireAttendanceEnabled } from './module-gate';
import { MAX_PERIOD_DAYS } from './period-window';
import type { AttendanceShift, DayRow, PeriodRow, TimeEntry } from './types';
import { pairEntries, summarise } from './variance';

// The manager's two reads of actual against scheduled (T&A design §2
// "Reports"): one calendar day, and one period. Both load the same two lists —
// published shifts through `modules/scheduling/server/attendance-read.ts`, the only door
// into scheduling data (AGENTS.md "Module isolation"), and this tenant's time
// entries — and hand them to the pure `variance.ts`. All the arithmetic lives
// there, so the day view and the period view can never disagree about a day:
// a period is `summarise` over exactly the rows the day view would print,
// less the ones still `upcoming`.
//
// `pay_rate` is neither read nor returned. Minutes only.

/**
 * - `attendance_disabled` — the tenant does not have the module.
 * - `invalid_request` — an unparseable date, an inverted range, or one longer
 *   than `MAX_PERIOD_DAYS` (T&A design §5: the report is a period report, not
 *   an unbounded history scan, and the cap is what keeps one request from
 *   pairing a year of shifts in memory).
 * - `forbidden` — a location filter naming a location this manager does not
 *   hold. A filter outside the scope is refused rather than silently narrowed,
 *   so a manager is told no instead of shown an empty day.
 */
export type ReportError = OwnerAccessError | 'invalid_request' | 'attendance_disabled' | 'subscription_required';

export type DailyReport = { rows: DayRow[]; timeZone: string };

/** Per-employee totals plus the whole-period footer the period view prints. */
export type PeriodTotals = {
  scheduledMinutes: number;
  actualMinutes: number;
  varianceMinutes: number;
};

export type PeriodReport = {
  employees: PeriodRow[];
  totals: PeriodTotals;
  timeZone: string;
  /** The range answered on, so a caller naming the report needs no second parse. */
  range: { from: string; to: string };
};

export { MAX_PERIOD_DAYS };

/** What the reads below narrow by: a caller's access, or the worker's whole tenant. */
type Scope = Pick<TenantStaffAccess, 'businessId' | 'locationIds'>;

const uuidValue = z.string().regex(uuidPattern);

const dailyQuery = z.object({
  date: isoDateValue,
  locationId: uuidValue.optional(),
}).strict();

const periodQuery = z.object({
  from: isoDateValue,
  to: isoDateValue,
  locationId: uuidValue.optional(),
}).strict()
  // `YYYY-MM-DD` sorts as it dates, so the order check needs no parsing.
  .refine((q) => q.from <= q.to)
  .refine((q) => spanDays(q.from, q.to) <= MAX_PERIOD_DAYS);

/** Calendar days covered by `[from, to]`, both ends included. */
function spanDays(from: string, to: string): number {
  const ms = new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime();
  return Math.round(ms / DAY_MS) + 1;
}

/**
 * The locations to read, given what the caller manages and what they asked for.
 *
 * `undefined` means every location the tenant context can see, which only an
 * owner with no filter gets; `listPublishedShifts` and `locationScopeSql` both
 * read it that way. A manager always carries an explicit list, so a scope that
 * somehow came back empty reads as no locations rather than as all of them.
 */
function reportScope(
  access: TenantStaffAccess,
  locationId: string | undefined,
): { locationIds: string[] | undefined } | { error: ReportError } {
  if (locationId === undefined) {
    return { locationIds: access.locationIds === 'all' ? undefined : access.locationIds };
  }
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };
  return { locationIds: [locationId] };
}

/**
 * Every time entry the report has to account for: the ones clocked inside the
 * window, and the ones clocked against a shift inside it whatever time they
 * were clocked at — a night shift's clock-out lands on the next calendar day
 * and the row it belongs to is the shift's.
 *
 * With `openToo`, every entry still open is selected wherever it started: on
 * today's page, unscheduled work clocked in yesterday and never closed is the
 * row most in need of a look, and "Now" on Today is read from this report.
 * Its row keeps its own date.
 *
 * Voided entries are selected too. They are excluded from every sum by
 * `variance.ts` and still listed on the row, because "this was voided" is what
 * explains a day that otherwise looks absent.
 *
 * Runs on the caller's `Tx`: the tenant context, and with it RLS, is the
 * caller's `withTenantContext`. The `business_id` predicate is belt and braces
 * on top of the policy.
 */
async function loadEntries(
  tx: Tx,
  access: Scope,
  window: { from: Date; to: Date },
  locationIds: string[] | undefined,
  shiftIds: string[],
  openToo: boolean,
): Promise<TimeEntry[]> {
  const byLocation = locationIds === undefined
    ? locationScopeSql(access, sql`e.location_id`)
    : sql`e.location_id = any(${sql.param(locationIds)}::uuid[])`;

  // Instants are selected as epochs for the same reason as `clock.ts`: Drizzle
  // hands back Postgres' text form, which `new Date` does not parse portably.
  const { rows } = await tx.execute(sql`
    select
      e.id, e.employee_id, e.location_id, e.shift_id, e.status,
      l.name as location_name,
      emp.first_name, emp.last_name,
      extract(epoch from e.clocked_in_at) as clocked_in_at,
      extract(epoch from e.clocked_out_at) as clocked_out_at,
      exists (
        select 1 from attendance.time_entry_correction c
        where c.time_entry_id = e.id and c.business_id = e.business_id
      ) as corrected,
      exists (select 1 from attendance.time_entry_correction c
        where c.time_entry_id = e.id and c.business_id = e.business_id
          and c.kind = 'edit' and c.corrected_by_user_id = emp.user_id) as employee_edited,
      exists (select 1 from attendance.time_entry_correction c
        where c.time_entry_id = e.id and c.business_id = e.business_id
          and c.kind = 'create' and c.corrected_by_user_id = emp.user_id) as employee_added
    from attendance.time_entry e
    join public.location l on l.id = e.location_id and l.business_id = e.business_id
    join public.employee emp on emp.id = e.employee_id and emp.business_id = e.business_id
    where e.business_id = ${access.businessId}
      and ${byLocation}
      and (
        (e.clocked_in_at >= ${window.from.toISOString()}::timestamptz
         and e.clocked_in_at < ${window.to.toISOString()}::timestamptz)
        or e.shift_id = any(${sql.param(shiftIds)}::uuid[])
        or (${openToo}::boolean and e.status = 'open')
      )
    order by e.clocked_in_at, e.id
  `);

  return rows.map((row): TimeEntry => ({
    id: String(row.id),
    employeeId: String(row.employee_id),
    employeeName: personName({ firstName: String(row.first_name), lastName: String(row.last_name) }),
    locationId: String(row.location_id),
    locationName: String(row.location_name),
    shiftId: row.shift_id === null ? null : String(row.shift_id),
    status: row.status as TimeEntry['status'],
    clockedInAt: new Date(Number(row.clocked_in_at) * 1000),
    clockedOutAt: row.clocked_out_at === null || row.clocked_out_at === undefined
      ? null
      : new Date(Number(row.clocked_out_at) * 1000),
    corrected: Boolean(row.corrected),
    employeeEdited: Boolean(row.employee_edited),
    employeeAdded: Boolean(row.employee_added),
  }));
}

/** The names the rows print, for the employees the shifts name. */
async function employeeNames(
  tx: Tx,
  businessId: string,
  employeeIds: string[],
): Promise<Map<string, string>> {
  if (employeeIds.length === 0) return new Map();
  const { rows } = await tx.execute(sql`
    select id, first_name, last_name
    from public.employee
    where business_id = ${businessId} and id = any(${sql.param(employeeIds)}::uuid[])
  `);
  return new Map(rows.map((row) => [String(row.id), personName({ firstName: String(row.first_name), lastName: String(row.last_name) })]));
}

/**
 * The rows for one window, in the tenant's zone. Shared by both reports so the
 * period totals are the sum of exactly the days the day view shows.
 *
 * A superseded or draft period contributes nothing: `listPublishedShifts`
 * returns only the current published version, so the entries clocked against a
 * replaced shift find no shift to pair with and read as unscheduled work,
 * which is what they now are.
 */
async function rowsFor(
  tx: Tx,
  access: Scope,
  timeZone: string,
  window: { from: Date; to: Date },
  locationIds: string[] | undefined,
  openToo = false,
  now = new Date(),
): Promise<DayRow[]> {
  const published = await listPublishedShifts(tx, access.businessId, {
    from: window.from,
    to: window.to,
    locationIds,
  });
  const names = await employeeNames(tx, access.businessId, [
    ...new Set(published.map((shift) => shift.employeeId)),
  ]);

  const shifts: AttendanceShift[] = published.map((shift) => ({
    shiftId: shift.shiftId,
    employeeId: shift.employeeId,
    // An assignment always resolves to an employee row of the same tenant, so
    // the fallback is unreachable; it keeps the map lookup total.
    employeeName: names.get(shift.employeeId) ?? '',
    locationId: shift.locationId,
    locationName: shift.locationName,
    start: new Date(shift.startsAt),
    end: new Date(shift.endsAt),
  }));

  const entries = await loadEntries(
    tx,
    access,
    window,
    locationIds,
    shifts.map((shift) => shift.shiftId),
    openToo,
  );

  return pairEntries(shifts, entries, timeZone, now);
}

/**
 * The day rows of every location for one window, for the manager alert scan:
 *the worker has no caller to scope by, so it reads what the
 * tenant context holds, open entries included, exactly as the day view would
 * show them at `now`. Runs on the caller's tenant transaction.
 */
export function listDayRows(
  tx: Tx,
  businessId: string,
  timeZone: string,
  window: { from: Date; to: Date },
  now: Date,
): Promise<DayRow[]> {
  return rowsFor(tx, { businessId, locationIds: 'all' }, timeZone, window, undefined, true, now);
}

/** One calendar date in the tenant's zone, employee by employee. */
export async function getDailyAttendance(
  request: OwnerRequest,
  query: unknown,
): Promise<DailyReport | { error: ReportError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = dailyQuery.safeParse(query);
  if (!parsed.success) return { error: 'invalid_request' };
  const scope = reportScope(access, parsed.data.locationId);
  if ('error' in scope) return scope;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;

    const timeZone = await tenantTimeZone(tx, access.businessId);
    const window = {
      from: fromLocal(parsed.data.date, 0, timeZone),
      to: fromLocal(parsed.data.date, 24 * 60, timeZone),
    };
    const now = Date.now();
    const today = window.from.getTime() <= now && now < window.to.getTime();
    return { rows: await rowsFor(tx, access, timeZone, window, scope.locationIds, today), timeZone };
  });
}

/**
 * `[from, to]` inclusive, in the tenant's zone, totalled per employee.
 *
 * The totals are summed from the returned rows rather than queried, so the
 * footer, the per-employee line and the days below it are one number three
 * times.
 */
export async function getPeriodAttendance(
  request: OwnerRequest,
  query: unknown,
): Promise<PeriodReport | { error: ReportError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = periodQuery.safeParse(query);
  if (!parsed.success) return { error: 'invalid_request' };
  const scope = reportScope(access, parsed.data.locationId);
  if ('error' in scope) return scope;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;

    const timeZone = await tenantTimeZone(tx, access.businessId);
    const window = {
      from: fromLocal(parsed.data.from, 0, timeZone),
      // Exclusive end: midnight opening the day after `to`.
      to: fromLocal(parsed.data.to, 24 * 60, timeZone),
    };
    // A period reports what has happened: a shift that has not begun is owed
    // nothing yet, as in the day view's worked-so-far totals, so it is neither
    // counted as scheduled nor exported as an absence.
    const rows = await rowsFor(tx, access, timeZone, window, scope.locationIds);
    const employees = summarise(rows.filter((row) => row.status !== 'upcoming'));

    const totals = employees.reduce<PeriodTotals>((sum, row) => ({
      scheduledMinutes: sum.scheduledMinutes + row.scheduledMinutes,
      actualMinutes: sum.actualMinutes + row.actualMinutes,
      varianceMinutes: sum.varianceMinutes + row.varianceMinutes,
    }), { scheduledMinutes: 0, actualMinutes: 0, varianceMinutes: 0 });

    return { employees, totals, timeZone, range: { from: parsed.data.from, to: parsed.data.to } };
  });
}
