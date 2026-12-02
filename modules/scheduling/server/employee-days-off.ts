import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { availabilityException, business } from '../../../db/schema/index';
import { employeeAccess, type EmployeeAccessError, type EmployeeIdentity } from '@/modules/scheduling/server/access';
import { isoDateValue } from '../../../lib/people/input';
import { addDays } from '../../../lib/dates';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import { localDates, localParts } from '../rules/zoned';
import type { Tx } from '../../../db/tx';

/**
 * Days off the employee enters themselves (§3.8 "Days off", ADR 0019): a
 * whole-day, hard "unavailable" availability exception, the same row the owner
 * can enter, marked `set_by_employee` so the employee can clear their own and
 * never the owner's or one approved leave made.
 *
 * A day off is availability, not leave: it needs no approval and it only
 * steers the next Generate. It therefore may not reach into what is already
 * decided — a day with a published shift is refused with that shift, so the
 * portal can point to a swap instead; a day inside approved leave is already
 * off. Dates run from today to `HORIZON_DAYS` ahead in the tenant's zone.
 */

export const HORIZON_DAYS = 84;

export type DayOffSource = 'me' | 'owner' | 'leave';
export type DayOffShift = {
  id: string;
  /** ISO 8601 instants; the caller formats them in `timeZone`. */
  startsAt: string;
  endsAt: string;
  locationName: string;
  roleName: string;
};
export type DaysOff = {
  timeZone: string;
  /** First and last date the employee may change, `YYYY-MM-DD`, inclusive. */
  today: string;
  lastDay: string;
  /** One entry per date; leave outranks the owner, who outranks the employee. */
  daysOff: { date: string; source: DayOffSource }[];
  /** Dates with a live published shift, which cannot be taken off here. */
  shiftDays: { date: string; shift: DayOffShift }[];
};
export type DayOffError =
  | EmployeeAccessError | 'invalid_request' | 'out_of_range' | 'on_leave' | 'already_set' | 'on_shift';

const dateInput = z.object({ date: isoDateValue }).strict();

export { addDays };

export async function horizon(tx: Tx, businessId: string) {
  const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business)
    .where(eq(business.id, businessId)).limit(1);
  const { timeZone } = tenant;
  const today = localParts(new Date(), timeZone).date;
  return { timeZone, today, lastDay: addDays(today, HORIZON_DAYS) };
}

/**
 * The employee's live published shifts touching local dates `from`..`to`.
 * Live means the same as the portal's schedule: published and not replaced by
 * a later published version (`listMyShifts`).
 */
export async function shiftDays(tx: Tx, access: EmployeeIdentity, from: string, to: string, timeZone: string) {
  const { rows } = await tx.execute(sql`
    select
      s.id,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at,
      l.name as location_name,
      r.name as role_name
    from scheduling.shift_assignment a
    join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    join public.location l on l.id = s.location_id and l.business_id = s.business_id
    join public.role r on r.id = s.role_id and r.business_id = s.business_id
    where a.business_id = ${access.businessId}
      and a.employee_id = ${access.employeeId}
      and p.status = 'published'
      and s.time_range && tstzrange(
        (${from}::date::timestamp at time zone ${timeZone}),
        ((${to}::date + 1)::timestamp at time zone ${timeZone}),
        '[)'
      )
      and not exists (
        select 1 from scheduling.schedule_period n
        where n.previous_version_id = p.id
          and n.business_id = p.business_id
          and n.status = 'published'
      )
    order by lower(s.time_range), s.id
  `);
  return rows.flatMap((row) => {
    const start = new Date(Number(row.starts_at) * 1000);
    const end = new Date(Number(row.ends_at) * 1000);
    const shift: DayOffShift = {
      id: String(row.id), startsAt: start.toISOString(), endsAt: end.toISOString(),
      locationName: String(row.location_name), roleName: String(row.role_name),
    };
    return localDates(start, end, timeZone).filter((date) => date >= from && date <= to).map((date) => ({ date, shift }));
  });
}

/** Approved leave covering `from`..`to`, one row per date, linked exception or not. */
export async function leaveDates(tx: Tx, access: EmployeeIdentity, from: string, to: string): Promise<string[]> {
  const { rows } = await tx.execute(sql`
    select distinct d::date::text as date
    from scheduling.leave_request lr
    cross join lateral generate_series(
      greatest(lr.start_date, ${from}::date)::timestamp,
      least(lr.end_date, ${to}::date)::timestamp,
      interval '1 day'
    ) d
    where lr.business_id = ${access.businessId}
      and lr.employee_id = ${access.employeeId}
      and lr.status = 'approved'
      and lr.end_date >= ${from}::date
      and lr.start_date <= ${to}::date
    order by 1
  `);
  return rows.map((row) => String(row.date));
}

/** Whole-day "unavailable" rows that are not leave's: the employee's and the owner's. */
function wholeDayOff(access: EmployeeIdentity) {
  return and(
    eq(availabilityException.businessId, access.businessId),
    eq(availabilityException.employeeId, access.employeeId),
    eq(availabilityException.isAvailable, false),
    isNull(availabilityException.startTime),
    isNull(availabilityException.leaveRequestId),
  );
}

export async function readMyDaysOff(request: OwnerRequest): Promise<{ daysOff: DaysOff } | { error: DayOffError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const { timeZone, today, lastDay } = await horizon(tx, access.businessId);
    const rows = await tx
      .select({ date: availabilityException.exceptionDate, setByEmployee: availabilityException.setByEmployee })
      .from(availabilityException)
      .where(and(wholeDayOff(access),
        sql`${availabilityException.exceptionDate} between ${today}::date and ${lastDay}::date`));

    const byDate = new Map<string, DayOffSource>();
    for (const row of rows) if (row.setByEmployee && !byDate.has(row.date)) byDate.set(row.date, 'me');
    for (const row of rows) if (!row.setByEmployee) byDate.set(row.date, 'owner');
    for (const date of await leaveDates(tx, access, today, lastDay)) byDate.set(date, 'leave');

    return {
      daysOff: {
        timeZone, today, lastDay,
        daysOff: [...byDate].map(([date, source]) => ({ date, source })).sort((a, b) => a.date.localeCompare(b.date)),
        shiftDays: await shiftDays(tx, access, today, lastDay, timeZone),
      },
    };
  });
}

type AddResult =
  | { dayOff: { date: string }; created: boolean }
  | { error: 'on_shift'; shift: DayOffShift }
  | { error: Exclude<DayOffError, 'on_shift'> };

export async function addMyDayOff(request: OwnerRequest, body: unknown): Promise<AddResult> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = dateInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { date } = parsed.data;

  return withTenantContext(access.businessId, async (tx): Promise<AddResult> => {
    const { timeZone, today, lastDay } = await horizon(tx, access.businessId);
    if (date < today || date > lastDay) return { error: 'out_of_range' };
    if ((await leaveDates(tx, access, date, date)).length > 0) return { error: 'on_leave' };
    const [onShift] = await shiftDays(tx, access, date, date, timeZone);
    if (onShift) return { error: 'on_shift', shift: onShift.shift };

    const existing = await tx.select({ setByEmployee: availabilityException.setByEmployee })
      .from(availabilityException)
      .where(and(wholeDayOff(access), eq(availabilityException.exceptionDate, date)));
    if (existing.some((row) => !row.setByEmployee)) return { error: 'already_set' };
    if (existing.length > 0) return { dayOff: { date }, created: false };
    // One employee entry per date: a day off replaces their hour window there.
    await tx.delete(availabilityException).where(and(
      eq(availabilityException.businessId, access.businessId),
      eq(availabilityException.employeeId, access.employeeId),
      eq(availabilityException.setByEmployee, true),
      eq(availabilityException.exceptionDate, date)));

    // The partial unique index turns a concurrent double tap into one row.
    const inserted = await tx.insert(availabilityException).values({
      businessId: access.businessId, employeeId: access.employeeId, exceptionDate: date,
      isAvailable: false, startTime: null, endTime: null, kind: 'hard', setByEmployee: true,
    }).onConflictDoNothing().returning({ id: availabilityException.id });
    return { dayOff: { date }, created: inserted.length > 0 };
  });
}

export async function removeMyDayOff(
  request: OwnerRequest, date: string | null,
): Promise<{ dayOff: { date: string } } | { error: DayOffError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = dateInput.safeParse({ date });
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const { today } = await horizon(tx, access.businessId);
    // A past day off is a record of what the generator was told; it stays.
    if (parsed.data.date < today) return { error: 'out_of_range' as const };
    const removed = await tx.delete(availabilityException)
      .where(and(wholeDayOff(access), eq(availabilityException.setByEmployee, true),
        eq(availabilityException.exceptionDate, parsed.data.date)))
      .returning({ id: availabilityException.id });
    return removed.length > 0 ? { dayOff: { date: parsed.data.date } } : { error: 'not_found' as const };
  });
}
