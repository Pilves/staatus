import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { business, employee, role } from '../../../db/schema/index';
import { readCalendarDisplay } from '@/lib/owner/calendar-display-read';
import type { CalendarDisplay } from '@/lib/owner/calendar-display';
import { DAY_MS } from '@/lib/dates';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import { holidaysBetween, shortenedDaysBetween } from './payroll/holidays';

export type TeamShift = {
  id: string;
  employeeId: string;
  /** ISO 8601 instants; the caller buckets them by day in `timeZone`. */
  startsAt: string;
  endsAt: string;
  roleName: string;
  locationName: string;
  /** Planned unpaid break in minutes, when there is one (ADR 0059). */
  breakMinutes?: number;
  /** Visible only to the holder. */
  note?: string;
};

/** `color` is the owner's pick for the person, null for none. */
export type TeamPerson = { id: string; firstName: string; lastName: string; color?: string | null };

/**
 * A whole day someone is unavailable: a day off they marked, approved leave or
 * an owner's exception, told apart nowhere, so a colleague never learns why.
 * `roles` keeps days off available under the role filter, without repeating rows.
 */
export type TeamDayOff = { employeeId: string; date: string; roles: string[] };

/** Days the team calendar covers, today included (§3.8 "Team calendar"). */
export const TEAM_CALENDAR_DAYS = 28;

/**
 * Published shifts of the employee's team for the next four weeks, or for
 * `window` (a month the employee picked, past or future): every
 * shift the employee works, plus every colleague's shift at one of the
 * employee's locations, in any role (§3.8 "Team calendar").
 *
 * Same period rule as `listMyShifts`: published and not replaced by a later
 * published version, so a draft never reaches an employee. Open shifts stay on
 * "Up for grabs"; erased colleagues are left out (§2.5). Alongside, the same
 * people's whole days of hard unavailability in the window, without a reason.
 */
export async function listTeamCalendar(
  request: OwnerRequest,
  window?: { start: string; days: number },
  now = new Date(),
): Promise<{ me: string; timeZone: string; display: CalendarDisplay; people: TeamPerson[]; shifts: TeamShift[]; daysOff: TeamDayOff[]; roleOrder: string[]; holidays: { date: string; key: string }[]; shortenedDays: string[] } | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  // A day either side of the window so the caller's tenant-zone days are covered whatever the offset.
  const start = window ? Date.parse(`${window.start}T00:00:00Z`) : now.getTime();
  const from = new Date(start - DAY_MS).toISOString();
  const to = new Date(start + ((window?.days ?? TEAM_CALENDAR_DAYS) + 1) * DAY_MS).toISOString();

  return withTenantContext(access.businessId, async (tx) => {
    const [tenant] = await tx
      .select({ timeZone: business.timeZone, jurisdiction: business.jurisdiction })
      .from(business)
      .where(eq(business.id, access.businessId))
      .limit(1);

    const { effective: display } = await readCalendarDisplay(tx, access.businessId);

    // Epochs rather than timestamps, for the reason given in employee-read.ts.
    const { rows } = await tx.execute(sql`
      select
        s.id,
        a.employee_id,
        e.first_name,
        e.last_name,
        e.color,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        s.break_minutes,
        case when a.employee_id = ${access.employeeId} then s.note end as note,
        r.name as role_name,
        l.name as location_name
      from scheduling.shift_assignment a
      join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.employee e on e.id = a.employee_id and e.business_id = a.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      where a.business_id = ${access.businessId}
        and p.status = 'published'
        and not exists (
          select 1 from scheduling.schedule_period n
          where n.previous_version_id = p.id
            and n.business_id = p.business_id
            and n.status = 'published'
        )
        and s.time_range && tstzrange(${from}::timestamptz, ${to}::timestamptz)
        and e.erased_at is null
        and (
          a.employee_id = ${access.employeeId}
          or s.location_id in (
            select location_id from public.employee_location
            where employee_id = ${access.employeeId} and business_id = ${access.businessId}
          )
        )
      order by starts_at, s.id
    `);

    // Whole-day hard "unavailable" only: a window or a soft wish is not a day
    // off. Dates are local, so the window's edges are widened like `from`/`to`.
    const days = await tx.execute(sql`
      select
        x.employee_id,
        e.first_name,
        e.last_name,
        e.color,
        x.exception_date::text as date,
        array(
          select r.name from public.employee_role er
          join public.role r on r.id = er.role_id and r.business_id = er.business_id
          where er.employee_id = x.employee_id and er.business_id = x.business_id
          order by r.name
        ) as roles
      from (
        select business_id, employee_id, exception_date, is_available, start_time, kind from scheduling.availability_exception
        union all
        select w.business_id, w.employee_id, d::date, false, null::time, 'hard'::scheduling.availability_kind
        from scheduling.weekday_preference w cross join generate_series(${from}::timestamptz::date::timestamp, ${to}::timestamptz::date::timestamp, interval '1 day') d
        where w.choice = 'cannot' and w.business_id = ${access.businessId} and extract(isodow from d) = w.weekday
      ) x
      join public.employee e on e.id = x.employee_id and e.business_id = x.business_id
      where x.business_id = ${access.businessId}
        and not x.is_available
        and x.start_time is null
        and x.kind = 'hard'
        and x.exception_date between ${from}::timestamptz::date and ${to}::timestamptz::date
        and e.erased_at is null
        and (
          x.employee_id = ${access.employeeId}
          or x.employee_id in (
            select employee_id from public.employee_location
            where business_id = ${access.businessId}
              and location_id in (
                select location_id from public.employee_location
                where employee_id = ${access.employeeId} and business_id = ${access.businessId}
              )
          )
        )
      group by x.business_id, x.employee_id, e.first_name, e.last_name, e.color, x.exception_date
      order by x.exception_date, x.employee_id
    `);

    const people = new Map<string, TeamPerson>();
    const [viewer] = await tx.select({ id: employee.id, firstName: employee.firstName, lastName: employee.lastName, color: employee.color })
      .from(employee).where(and(eq(employee.businessId, access.businessId), eq(employee.id, access.employeeId), isNull(employee.erasedAt))).limit(1);
    if (viewer) people.set(viewer.id, viewer);
    const shifts = rows.map((row): TeamShift => {
      const employeeId = String(row.employee_id);
      if (!people.has(employeeId)) {
        people.set(employeeId, { id: employeeId, firstName: String(row.first_name), lastName: String(row.last_name), color: row.color === null ? null : String(row.color) });
      }
      return {
        id: String(row.id),
        employeeId,
        startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
        endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
        roleName: String(row.role_name),
        locationName: String(row.location_name),
        ...(Number(row.break_minutes) > 0 && { breakMinutes: Number(row.break_minutes) }),
        ...(row.note != null && { note: String(row.note) }),
      };
    });

    const daysOff = days.rows.map((row): TeamDayOff => {
      const employeeId = String(row.employee_id);
      if (!people.has(employeeId)) {
        people.set(employeeId, { id: employeeId, firstName: String(row.first_name), lastName: String(row.last_name), color: row.color === null ? null : String(row.color) });
      }
      return { employeeId, date: String(row.date), roles: (row.roles as string[]).map(String) };
    });
    const shownRoles = [...new Set([...shifts.map(shift => shift.roleName), ...daysOff.flatMap(day => day.roles)])];

    return {
      me: access.employeeId,
      timeZone: tenant.timeZone,
      display,
      people: [...people.values()],
      shifts,
      daysOff,
      roleOrder: shownRoles.length ? (await tx.select({ name: role.name }).from(role).where(and(eq(role.businessId, access.businessId), inArray(role.name, shownRoles))).orderBy(asc(role.position), asc(role.name), asc(role.id))).map(row => row.name) : [],
      // Public holidays and §53 shortened days from the payroll table, by the same widened dates.
      holidays: holidaysBetween(tenant.jurisdiction, from.slice(0, 10), to.slice(0, 10)),
      shortenedDays: shortenedDaysBetween(tenant.jurisdiction, from.slice(0, 10), to.slice(0, 10)),
    };
  });
}
