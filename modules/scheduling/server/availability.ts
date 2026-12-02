import { and, asc, between, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { availabilityException, availabilityTemplate, business, leaveRequest, weekdayPreference } from '../../../db/schema/index';
import { readableEmployee, readableRetainedEmployee, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import { type OwnerAccessError, type OwnerRequest } from '@/modules/scheduling/server/access';
import { minutes, short } from './staffing';
import { addDays } from './schedule-view';
import { builderDayContext, type BuilderAvailability } from './builder-view';
import type { Tx } from '../../../db/tx';

// Postgres `time` reads back as HH:MM:SS; the owner works in whole minutes.
const timeValue = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const kind = z.enum(['hard', 'soft']);
const weekday = z.number().int().min(1).max(7);

// A window is valid if start and end differ. Overnight windows (endTime < startTime,
// e.g. 22:00–06:00) are allowed — the rule layer wraps them past midnight.
const templateEntry = z.object({ weekday, startTime: timeValue, endTime: timeValue, kind })
  .strict().refine(({ startTime, endTime }) => startTime !== endTime);

// Two minute-space windows overlap when their covered intervals share any minute,
// accounting for overnight wrap-around (end < start means the window crosses midnight).
function windowsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const aOvernight = aEnd <= aStart;
  const bOvernight = bEnd <= bStart;
  if (!aOvernight && !bOvernight) return aStart < bEnd && bStart < aEnd;
  if (aOvernight && bOvernight) return true; // both cover midnight
  // One is overnight: covers [onStart, 1440) ∪ [0, onEnd). Check each portion.
  const [onStart, onEnd] = aOvernight ? [aStart, aEnd] : [bStart, bEnd];
  const [rStart, rEnd] = aOvernight ? [bStart, bEnd] : [aStart, aEnd];
  return rStart < onEnd || rEnd > onStart;
}

// A weekday may hold several windows, but two of them may not overlap: the
// generator reads the union as one availability answer per moment.
export const availabilityTemplateInput = z.object({ entries: z.array(templateEntry).max(100) })
  .strict().refine(({ entries }) => entries.every((entry, index) => !entries.some((other, otherIndex) =>
    otherIndex < index && other.weekday === entry.weekday
    && windowsOverlap(minutes(entry.startTime), minutes(entry.endTime), minutes(other.startTime), minutes(other.endTime)))));

// A run of days is bounded like a leave range (`leave.ts`): one row per day,
// so a typo cannot expand into years of blocking rows.
const maxRunDays = 366;
const boundedRun = ({ exceptionDate, untilDate }: { exceptionDate: string; untilDate?: string }) => untilDate === undefined
  || (untilDate >= exceptionDate && untilDate < addDays(exceptionDate, maxRunDays));
function runDates({ exceptionDate, untilDate }: { exceptionDate: string; untilDate?: string }) {
  const dates = [exceptionDate];
  while (untilDate && dates.at(-1)! < untilDate) dates.push(addDays(dates.at(-1)!, 1));
  return dates;
}

export const availabilityExceptionInput = z.object({
  exceptionDate: isoDateValue,
  // The last day of a run, inclusive: the same answer on every day.
  untilDate: isoDateValue.optional(),
  isAvailable: z.boolean(),
  startTime: z.union([timeValue, z.null()]),
  endTime: z.union([timeValue, z.null()]),
  kind,
}).strict()
  // Either a whole-day answer or a complete window; "available" needs the window.
  .refine(({ isAvailable, startTime, endTime }) => (startTime === null) === (endTime === null) && (!isAvailable || startTime !== null))
  .refine(({ startTime, endTime }) => startTime === null || endTime === null || startTime !== endTime)
  .refine(boundedRun);

// Mark available from the Schedule grid: the same run of days.
export const markAvailableInput = z.object({
  markAvailable: z.literal(true),
  exceptionDate: isoDateValue,
  untilDate: isoDateValue.optional(),
}).strict().refine(boundedRun);


export type AvailabilityEntry = { id: string; weekday: number; startTime: string; endTime: string; kind: 'hard' | 'soft' };
export type AvailabilityException = {
  id: string; exceptionDate: string; isAvailable: boolean;
  startTime: string | null; endTime: string | null; kind: 'hard' | 'soft';
};
/** `updatedAt` is the newest row's `created_at`: the template is replaced as a set, so that is its last save. */
export type Availability = { weekdayPreferences?: { weekday: number; choice: string }[]; id: string; entries: AvailabilityEntry[]; exceptions: AvailabilityException[]; updatedAt: string | null };
type AvailabilityError = OwnerAccessError | 'invalid_request' | 'invalid_id';
type MarkAvailableError = AvailabilityError | 'on_leave' | 'weekday_cannot';

const entryColumns = {
  id: availabilityTemplate.id, weekday: availabilityTemplate.weekday,
  startTime: availabilityTemplate.startTime, endTime: availabilityTemplate.endTime, kind: availabilityTemplate.kind,
  createdAt: availabilityTemplate.createdAt,
};
const exceptionColumns = {
  id: availabilityException.id, exceptionDate: availabilityException.exceptionDate,
  isAvailable: availabilityException.isAvailable, startTime: availabilityException.startTime,
  endTime: availabilityException.endTime, kind: availabilityException.kind,
  createdAt: availabilityException.createdAt,
};

async function read(tx: Tx, businessId: string, employeeId: string): Promise<Availability> {
  const entries = await tx.select(entryColumns).from(availabilityTemplate)
    .where(and(eq(availabilityTemplate.employeeId, employeeId), eq(availabilityTemplate.businessId, businessId)))
    .orderBy(asc(availabilityTemplate.weekday), asc(availabilityTemplate.startTime), asc(availabilityTemplate.id));
  const exceptions = await tx.select(exceptionColumns).from(availabilityException)
    .where(and(eq(availabilityException.employeeId, employeeId), eq(availabilityException.businessId, businessId)))
    .orderBy(asc(availabilityException.exceptionDate), asc(availabilityException.id));
  const newest = Math.max(...[...entries, ...exceptions].map((row) => row.createdAt.getTime()));
  return {
    id: employeeId,
    weekdayPreferences: await tx.select({ weekday: weekdayPreference.weekday, choice: weekdayPreference.choice }).from(weekdayPreference).where(and(eq(weekdayPreference.businessId, businessId), eq(weekdayPreference.employeeId, employeeId))).orderBy(weekdayPreference.weekday),
    entries: entries.map((row) => ({
      id: row.id, weekday: row.weekday, startTime: short(row.startTime), endTime: short(row.endTime), kind: row.kind,
    })),
    exceptions: exceptions.map((row) => ({
      id: row.id, exceptionDate: row.exceptionDate, isAvailable: row.isAvailable,
      startTime: row.startTime && short(row.startTime), endTime: row.endTime && short(row.endTime), kind: row.kind,
    })),
    updatedAt: Number.isFinite(newest) ? new Date(newest).toISOString() : null,
  };
}

/** Read-only, so a location manager may see it for their own people (§3.6); editing stays with the owner. */
export async function getAvailability(
  request: OwnerRequest, employeeId: string,
): Promise<{ availability: Availability } | { error: AvailabilityError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    // Retained, not erased: this read backs the person page, which §2.5 keeps
    // reachable and read-only after erasure. Refusing here would make that page
    // answer `not_found`, which `pageRead` turns into a 404 for a record the
    // People list still links to. Editing stays shut — every write below goes
    // through `ownsEmployee`.
    const readable = await readableRetainedEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    return { availability: await read(tx, access.businessId, employeeId) };
  });
}

/** The weekly template is one set: replacing it deletes and reinserts atomically. */
export async function replaceAvailabilityTemplate(
  request: OwnerRequest, employeeId: string, input: unknown,
): Promise<{ availability: Availability } | { error: AvailabilityError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = availabilityTemplateInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    await tx.delete(availabilityTemplate)
      .where(and(eq(availabilityTemplate.employeeId, employeeId), eq(availabilityTemplate.businessId, access.businessId)));
    if (parsed.data.entries.length) {
      await tx.insert(availabilityTemplate)
        .values(parsed.data.entries.map((entry) => ({ businessId: access.businessId, employeeId, ...entry })));
    }
    return { availability: await read(tx, access.businessId, employeeId) };
  });
}

export async function addAvailabilityException(
  request: OwnerRequest, employeeId: string, input: unknown,
): Promise<{ availability: Availability } | { error: AvailabilityError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = availabilityExceptionInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const data = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const dates = runDates(data);
    // The same exception saved again (a retry, a replayed submit) is the one
    // row already there: `availability_exception_owner_uq` makes it a no-op.
    // A run is one statement, so every day is written or none is.
    await tx.insert(availabilityException).values(dates.map((exceptionDate) => ({
      businessId: access.businessId, employeeId, exceptionDate,
      isAvailable: data.isAvailable, startTime: data.startTime, endTime: data.endTime, kind: data.kind,
    }))).onConflictDoNothing();
    return { availability: await read(tx, access.businessId, employeeId) };
  });
}

/**
 * Mark available, the reverse of a Mark unavailable run: on each
 * day it removes the hard unavailability a manager or the employee entered,
 * whole-day or timed, and where the weekly hours then still leave no time
 * that day it adds a whole-day available exception, which replaces them
 * (§3.2). Approved leave and the employee's own "can't work" weekday
 * (ADR 0053) are not lifted from here: a run touching either is refused and
 * nothing is written.
 */
export async function markAvailable(
  request: OwnerRequest, employeeId: string, input: unknown,
): Promise<{ availability: Availability } | { error: MarkAvailableError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = markAvailableInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const dates = runDates(parsed.data);
  const [from, to] = [dates[0], dates.at(-1)!];

  return withTenantContext(access.businessId, async (tx) => {
    // Locks the person, so this serializes with generation and erasure (ADR 0053).
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const [leave] = await tx.select({ id: leaveRequest.id }).from(leaveRequest).where(and(
      eq(leaveRequest.businessId, access.businessId), eq(leaveRequest.employeeId, employeeId),
      eq(leaveRequest.status, 'approved'), lte(leaveRequest.startDate, to), gte(leaveRequest.endDate, from))).limit(1);
    if (leave) return { error: 'on_leave' as const };
    const cannot = await tx.select({ weekday: weekdayPreference.weekday }).from(weekdayPreference).where(and(
      eq(weekdayPreference.businessId, access.businessId), eq(weekdayPreference.employeeId, employeeId),
      eq(weekdayPreference.choice, 'cannot')));
    const isoWeekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
    if (dates.some((date) => cannot.some((row) => row.weekday === isoWeekday(date)))) return { error: 'weekday_cannot' as const };

    const theirs = and(eq(availabilityException.businessId, access.businessId), eq(availabilityException.employeeId, employeeId));
    await tx.delete(availabilityException).where(and(theirs, inArray(availabilityException.exceptionDate, dates),
      eq(availabilityException.isAvailable, false), eq(availabilityException.kind, 'hard'), isNull(availabilityException.leaveRequestId)));
    // What is left reads as the grid reads it (`builderDayContext`), carry-over
    // from the day before included: a day with no hard time left opens whole.
    const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, access.businessId));
    const templates = await tx.select({ weekday: availabilityTemplate.weekday, start: availabilityTemplate.startTime, end: availabilityTemplate.endTime })
      .from(availabilityTemplate).where(and(eq(availabilityTemplate.businessId, access.businessId),
        eq(availabilityTemplate.employeeId, employeeId), eq(availabilityTemplate.kind, 'hard')));
    const left = await tx.select(exceptionColumns).from(availabilityException)
      .where(and(theirs, between(availabilityException.exceptionDate, addDays(from, -1), addDays(to, 1))));
    const context: BuilderAvailability = {
      employeeId, pending: [],
      templates: templates.map((row) => ({ weekday: row.weekday, startMinutes: minutes(row.start), endMinutes: minutes(row.end), kind: 'hard' })),
      exceptions: left.map((row) => ({
        date: row.exceptionDate, isAvailable: row.isAvailable, kind: row.kind, approvedLeave: false,
        startMinutes: row.startTime === null ? null : minutes(row.startTime), endMinutes: row.endTime === null ? null : minutes(row.endTime),
      })),
    };
    const closed = dates.filter((date) => builderDayContext(context, date, tenant.timeZone).state === 'unavailable');
    if (closed.length) {
      await tx.insert(availabilityException).values(closed.map((exceptionDate) => ({
        businessId: access.businessId, employeeId, exceptionDate, isAvailable: true, startTime: null, endTime: null, kind: 'hard' as const,
      }))).onConflictDoNothing();
    }
    return { availability: await read(tx, access.businessId, employeeId) };
  });
}

export async function removeAvailabilityException(
  request: OwnerRequest, employeeId: string, exceptionId: string,
): Promise<{ availability: Availability } | { error: AvailabilityError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId) || !uuidPattern.test(exceptionId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const [removed] = await tx.delete(availabilityException)
      .where(and(eq(availabilityException.id, exceptionId), eq(availabilityException.employeeId, employeeId),
        eq(availabilityException.businessId, access.businessId)))
      .returning({ id: availabilityException.id });
    if (!removed) return { error: 'not_found' as const };
    return { availability: await read(tx, access.businessId, employeeId) };
  });
}
