import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { availabilityException, availabilityTemplate } from '../../../db/schema/index';
import { employeeAccess, type EmployeeAccessError, type EmployeeIdentity } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import { addDays, horizon, leaveDates, shiftDays, type DayOffShift } from './employee-days-off';

/**
 * Availability and unavailability the employee enters themselves, by the day
 * or by the hour (§3.8, extending ADR 0019's days off): the same hard
 * `availability_exception` rows the owner enters, marked `set_by_employee`.
 *
 * "Available 10:00–14:00" replaces the weekly template for that date and
 * "unavailable 08:00–12:00" cuts that window out of it — both already read by
 * `rules/availability.ts`, so the generator needs nothing new. A whole-day
 * available entry replaces the weekly template for the full local day.
 *
 * One employee entry per date (the partial unique index): a new entry on a
 * date replaces theirs. Like a day off, an entry steers the next Generate
 * only, so a date with approved leave, the owner's own entry or a live
 * published shift is refused.
 */

export type MyAvailabilityEntry = {
  id: string;
  date: string;
  available: boolean;
  /** `HH:MM`, both null for a whole day. */
  startTime: string | null;
  endTime: string | null;
};
export type MyAvailability = { timeZone: string; today: string; lastDay: string; blockedDates: string[]; entries: MyAvailabilityEntry[]; weekly: { weekday: number; startTime: string; endTime: string; kind: 'hard' | 'soft' }[] };
export type AvailabilityEntryError =
  | EmployeeAccessError | 'invalid_request' | 'invalid_id' | 'out_of_range' | 'on_leave' | 'already_set';

const timeValue = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const entryInput = z.object({
  available: z.boolean(),
  startDate: isoDateValue,
  endDate: isoDateValue,
  startTime: z.union([timeValue, z.null()]),
  endTime: z.union([timeValue, z.null()]),
}).strict()
  .refine(({ startDate, endDate }) => endDate >= startDate)
  .refine(({ startTime, endTime }) => (startTime === null) === (endTime === null) && (startTime === null || startTime !== endTime));

const short = (time: string | null) => time && time.slice(0, 5);

function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

function mine(access: EmployeeIdentity) {
  return and(
    eq(availabilityException.businessId, access.businessId),
    eq(availabilityException.employeeId, access.employeeId),
    eq(availabilityException.setByEmployee, true),
  );
}

export async function readMyAvailability(
  request: OwnerRequest,
): Promise<{ availability: MyAvailability } | { error: AvailabilityEntryError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const { timeZone, today, lastDay } = await horizon(tx, access.businessId);
    const rows = await tx.select({
      id: availabilityException.id, date: availabilityException.exceptionDate, available: availabilityException.isAvailable,
      startTime: availabilityException.startTime, endTime: availabilityException.endTime,
    }).from(availabilityException)
      .where(and(mine(access), sql`${availabilityException.exceptionDate} between ${today}::date and ${lastDay}::date`))
      .orderBy(asc(availabilityException.exceptionDate));
    const ownerEntries = await tx.select({ date: availabilityException.exceptionDate }).from(availabilityException).where(and(
      eq(availabilityException.businessId, access.businessId), eq(availabilityException.employeeId, access.employeeId),
      eq(availabilityException.setByEmployee, false), isNull(availabilityException.leaveRequestId),
      sql`${availabilityException.exceptionDate} between ${today}::date and ${lastDay}::date`,
    ));
    const blockedDates = [...new Set([...ownerEntries.map(row => row.date), ...await leaveDates(tx, access, today, lastDay)])];
    const weekly = await tx.select({ weekday: availabilityTemplate.weekday, startTime: availabilityTemplate.startTime, endTime: availabilityTemplate.endTime, kind: availabilityTemplate.kind })
      .from(availabilityTemplate).where(and(eq(availabilityTemplate.businessId, access.businessId), eq(availabilityTemplate.employeeId, access.employeeId)))
      .orderBy(asc(availabilityTemplate.weekday), asc(availabilityTemplate.startTime));
    return {
      availability: {
        timeZone, today, lastDay, blockedDates,
        weekly: weekly.map(row => ({ ...row, startTime: row.startTime.slice(0, 5), endTime: row.endTime.slice(0, 5) })),
        entries: rows.map((row) => ({ ...row, startTime: short(row.startTime), endTime: short(row.endTime) })),
      },
    };
  });
}

type AddResult =
  | { entries: { dates: string[] } }
  | { error: 'on_shift'; shift: DayOffShift }
  | { error: Exclude<AvailabilityEntryError, 'invalid_id'> };

export async function addMyAvailability(request: OwnerRequest, body: unknown): Promise<AddResult> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = entryInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { available, startDate, endDate, startTime, endTime } = parsed.data;

  return withTenantContext(access.businessId, async (tx): Promise<AddResult> => {
    const { timeZone, today, lastDay } = await horizon(tx, access.businessId);
    if (startDate < today || endDate > lastDay) return { error: 'out_of_range' };
    if ((await leaveDates(tx, access, startDate, endDate)).length > 0) return { error: 'on_leave' };
    const [onShift] = await shiftDays(tx, access, startDate, endDate, timeZone);
    if (onShift) return { error: 'on_shift', shift: onShift.shift };
    const [owners] = await tx.select({ id: availabilityException.id }).from(availabilityException).where(and(
      eq(availabilityException.businessId, access.businessId),
      eq(availabilityException.employeeId, access.employeeId),
      eq(availabilityException.setByEmployee, false),
      isNull(availabilityException.leaveRequestId),
      sql`${availabilityException.exceptionDate} between ${startDate}::date and ${endDate}::date`,
    )).limit(1);
    if (owners) return { error: 'already_set' };

    const dates = datesBetween(startDate, endDate);
    await tx.delete(availabilityException).where(and(mine(access), inArray(availabilityException.exceptionDate, dates)));
    await tx.insert(availabilityException).values(dates.map((exceptionDate) => ({
      businessId: access.businessId, employeeId: access.employeeId, exceptionDate,
      isAvailable: available, startTime, endTime, kind: 'hard' as const, setByEmployee: true,
    }))).onConflictDoNothing();
    return { entries: { dates } };
  });
}

export async function removeMyAvailability(
  request: OwnerRequest, id: string | null,
): Promise<{ entry: { id: string } } | { error: AvailabilityEntryError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  if (!id || !uuidPattern.test(id)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const { today } = await horizon(tx, access.businessId);
    // A past entry is a record of what the generator was told; it stays.
    const removed = await tx.delete(availabilityException)
      .where(and(mine(access), eq(availabilityException.id, id), sql`${availabilityException.exceptionDate} >= ${today}::date`))
      .returning({ id: availabilityException.id });
    return removed.length > 0 ? { entry: { id } } : { error: 'not_found' as const };
  });
}
