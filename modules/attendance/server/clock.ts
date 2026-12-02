import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import {
  listPublishedShifts,
  phoneClockOpenAt,
  tenantTimeZone,
  type ScheduledShift,
} from '../../scheduling/server/attendance-read';
import { employeeAccess, type EmployeeAccessError } from '@/lib/auth/employee-access';
import { uuidPattern } from '../../../lib/people/input';
import type { OwnerRequest } from '../../../lib/auth/owner-access';
import { fromLocal, localParts } from '../../scheduling/rules/zoned';
import type { Tx } from '../../../db/tx';
import { DAY_MS } from '../../../lib/dates';
import { requireAttendanceEnabled, requireAttendanceCore, requireEmployeeClock } from './module-gate';

// What an employee can do to their own attendance (T&A design §2 "Employee").
// Clock-in and clock-out live here; employee and manager corrections share
// the audited path in corrections.ts.
//
// Scheduling data is reached only through `modules/scheduling/server/attendance-read.ts`
// (AGENTS.md "Module isolation"); nothing here queries `scheduling.*`, and
// `pay_rate` is neither read nor returned.

/**
 * - `attendance_disabled` — the tenant does not have the module.
 * - `already_clocked_in` / `not_clocked_in` — the open entry is the state
 *   machine: one at a time, and only an open one can be closed.
 * - `shift_not_mine` — the shift is not the caller's published shift.
 * - `shift_not_now` — it is theirs, but not one that can be started yet or
 *   any more (accepted decision 1: from two hours before its start until its
 *   scheduled end). Outside that window the employee clocks in unscheduled.
 * - `unknown_location` — an unscheduled clock-in names a location the employee
 *   does not work at, or names none while they work at several.
 */
export type ClockError =
  | EmployeeAccessError
  | 'invalid_request'
  | 'attendance_disabled' | 'subscription_required' | 'clock_in_disabled'
  | 'already_clocked_in'
  | 'not_clocked_in'
  | 'shift_not_mine'
  | 'shift_not_now'
  | 'unknown_location';

/** One `attendance.time_entry`, as both surfaces show it. Instants are ISO strings. */
export type TimeEntryView = {
  id: string;
  kind: 'scheduled' | 'unscheduled';
  status: 'open' | 'closed' | 'voided';
  shiftId: string | null;
  locationId: string;
  locationName: string;
  /** The snapshot taken at clock-in, so variance survives a republish. Null when unscheduled. */
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  clockedInAt: string;
  clockedOutAt: string | null;
  note: string | null;
};

export type TodayShift = ScheduledShift & {
  entries: TimeEntryView[];
  /**
   * Inside its clock-in window right now. Only these are offered to bind a
   * clock-in: a shift later today is not one yet, and binding it anyway is
   * what turned "working without a shift" into a refusal.
   */
  startable: boolean;
};

export type MyToday = {
  /** The entry the clock-out button closes, whichever day it was opened on. */
  open: TimeEntryView | null;
  shifts: TodayShift[];
  locations: { id: string; name: string }[];
  timeZone: string;
};

/** Accepted decision 1. */
const CLOCK_IN_LEAD_MS = 2 * 60 * 60 * 1000;

/** Accepted decision 1: from two hours before the start until the scheduled end. */
function inClockInWindow(shift: { startsAt: string; endsAt: string }, now: number): boolean {
  return now >= new Date(shift.startsAt).getTime() - CLOCK_IN_LEAD_MS && now <= new Date(shift.endsAt).getTime();
}

/**
 * How far around now a shift is looked for at all. Wide enough that a shift
 * refused by the window is refused for *when* it is rather than for whose it
 * is: a week either side keeps `shift_not_now` the answer an employee who
 * tapped tomorrow's shift actually gets.
 */
const SHIFT_LOOKUP_MS = 7 * DAY_MS;

const uuidValue = z.string().regex(uuidPattern);

const clockInInput = z.object({
  shiftId: uuidValue.nullable().default(null),
  locationId: uuidValue.nullable().default(null),
  note: z.string().max(500).nullable().default(null),
}).strict();

const clockOutInput = z.object({
  note: z.string().max(500).nullable().default(null),
}).strict();

// Instants are selected as epochs for the same reason as `employee-read.ts`:
// Drizzle hands back Postgres' text form, which `new Date` does not parse
// portably.
const entryQuery = sql`
  select
    e.id, e.kind, e.status, e.shift_id, e.location_id, e.note,
    l.name as location_name,
    extract(epoch from e.scheduled_start_at) as scheduled_start_at,
    extract(epoch from e.scheduled_end_at) as scheduled_end_at,
    extract(epoch from e.clocked_in_at) as clocked_in_at,
    extract(epoch from e.clocked_out_at) as clocked_out_at
  from attendance.time_entry e
  join public.location l on l.id = e.location_id and l.business_id = e.business_id`;

const instant = (value: unknown): string | null =>
  value === null || value === undefined ? null : new Date(Number(value) * 1000).toISOString();

const toView = (row: Record<string, unknown>): TimeEntryView => ({
  id: String(row.id),
  kind: row.kind as TimeEntryView['kind'],
  status: row.status as TimeEntryView['status'],
  shiftId: row.shift_id === null ? null : String(row.shift_id),
  locationId: String(row.location_id),
  locationName: String(row.location_name),
  scheduledStartAt: instant(row.scheduled_start_at),
  scheduledEndAt: instant(row.scheduled_end_at),
  clockedInAt: instant(row.clocked_in_at)!,
  clockedOutAt: instant(row.clocked_out_at),
  note: row.note === null ? null : String(row.note),
});

async function loadEntry(tx: Tx, businessId: string, entryId: string): Promise<TimeEntryView> {
  const { rows } = await tx.execute(sql`
    ${entryQuery} where e.id = ${entryId} and e.business_id = ${businessId}
  `);
  return toView(rows[0]);
}

/**
 * `[start, end)` of the current day in the tenant's zone. "Today" is the
 * tenant's calendar day, never the server's: a clock-in at 00:30 in Tallinn
 * belongs to the day the employee is living, not to the UTC one.
 */
function tenantDay(now: Date, timeZone: string): { from: Date; to: Date } {
  const { date } = localParts(now, timeZone);
  return { from: fromLocal(date, 0, timeZone), to: fromLocal(date, 24 * 60, timeZone) };
}

/** The locations this employee works at, the only ones an unscheduled entry may name. */
async function ownLocations(
  tx: Tx,
  businessId: string,
  employeeId: string,
): Promise<{ id: string; name: string }[]> {
  const { rows } = await tx.execute(sql`
    select l.id, l.name
    from public.employee_location el
    join public.location l on l.id = el.location_id and l.business_id = el.business_id
    where el.business_id = ${businessId} and el.employee_id = ${employeeId}
    order by l.name, l.id
  `);
  return rows.map((row) => ({ id: String(row.id), name: String(row.name) }));
}

async function hasOpenEntry(tx: Tx, businessId: string, employeeId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from attendance.time_entry
    where business_id = ${businessId} and employee_id = ${employeeId} and status = 'open'
  `);
  return rows.length > 0;
}

/**
 * Postgres `unique_violation` from `time_entry_one_open_uq`, walked out of the
 * wrapper Drizzle puts around the driver's error — the same read `swaps.ts`
 * does of its exclusion constraint. The pre-check loses a double tap by a
 * millisecond; the partial unique index never does.
 */
function isUniqueViolation(error: unknown): boolean {
  let cursor: unknown = error;
  while (typeof cursor === 'object' && cursor !== null) {
    if ((cursor as { code?: unknown }).code === '23505') return true;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}

/** What a clock-in writes, once the shift or the location has been resolved. */
type ClockInTarget = {
  kind: 'scheduled' | 'unscheduled';
  shiftId: string | null;
  locationId: string;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
};

async function scheduledTarget(
  tx: Tx,
  businessId: string,
  employeeId: string,
  shiftId: string,
): Promise<ClockInTarget | { error: ClockError }> {
  const now = Date.now();
  const shift = (await listPublishedShifts(tx, businessId, {
    from: new Date(now - SHIFT_LOOKUP_MS),
    to: new Date(now + SHIFT_LOOKUP_MS),
    employeeId,
  })).find((candidate) => candidate.shiftId === shiftId);
  // A draft, a superseded version and a colleague's shift are all the same
  // answer: the read interface does not list it, so it is not theirs to start.
  if (!shift) return { error: 'shift_not_mine' };

  if (!inClockInWindow(shift, now)) return { error: 'shift_not_now' };
  return targetOf(shift);
}

const targetOf = (shift: ScheduledShift): ClockInTarget => ({
  kind: 'scheduled',
  shiftId: shift.shiftId,
  // Both copied onto the entry: republishing the period replaces the shift,
  // and the variance report still has the times that were promised.
  scheduledStartAt: shift.startsAt,
  scheduledEndAt: shift.endsAt,
  locationId: shift.locationId,
});

async function unscheduledTarget(
  tx: Tx,
  businessId: string,
  employeeId: string,
  locationId: string | null,
): Promise<ClockInTarget | { error: ClockError }> {
  const own = await ownLocations(tx, businessId, employeeId);
  // One location is no choice at all, so the portal does not ask for it.
  const chosen = locationId ?? (own.length === 1 ? own[0].id : null);
  if (chosen === null || !own.some((location) => location.id === chosen)) {
    return { error: 'unknown_location' };
  }
  return {
    kind: 'unscheduled',
    shiftId: null,
    scheduledStartAt: null,
    scheduledEndAt: null,
    locationId: chosen,
  };
}

/**
 * The one write a clock-in is, whoever asked for it. The portal and the kiosk
 * both end here, so the auto-close, the snapshot and the open-entry backstop
 * cannot drift between the two doors.
 */
async function insertEntry(
  tx: Tx,
  businessId: string,
  employeeId: string,
  target: ClockInTarget,
  note: string | null,
  createdByUserId: string | null,
): Promise<{ entry: TimeEntryView } | { error: ClockError }> {
  let entryId: string;
  try {
    const { rows } = await tx.execute(sql`
      insert into attendance.time_entry (
        business_id, employee_id, location_id, kind, status, shift_id,
        scheduled_start_at, scheduled_end_at, clocked_in_at, note, created_by_user_id
      )
      values (
        ${businessId}, ${employeeId}, ${target.locationId},
        ${target.kind}::attendance.entry_kind, 'open', ${target.shiftId},
        ${target.scheduledStartAt}::timestamptz, ${target.scheduledEndAt}::timestamptz,
        now(), ${note}, ${createdByUserId}
      )
      returning id
    `);
    entryId = String(rows[0].id);
  } catch (error) {
    // The transaction is aborted here, so nothing may be read from it: the
    // error is the whole answer, and the rollback is what the caller wants.
    if (isUniqueViolation(error)) return { error: 'already_clocked_in' as ClockError };
    throw error;
  }
  return { entry: await loadEntry(tx, businessId, entryId) };
}

/** `status = 'open'` is the lock: a second clock-out updates no row. */
async function closeEntry(
  tx: Tx,
  businessId: string,
  employeeId: string,
  note: string | null,
): Promise<{ entry: TimeEntryView } | { error: ClockError }> {
  const { rows } = await tx.execute(sql`
    update attendance.time_entry
    set status = 'closed',
        clocked_out_at = now(),
        note = coalesce(${note}::text, note)
    where business_id = ${businessId}
      and employee_id = ${employeeId}
      and status = 'open'
    returning id
  `);
  if (rows.length === 0) return { error: 'not_clocked_in' as ClockError };
  return { entry: await loadEntry(tx, businessId, String(rows[0].id)) };
}

/** The entry an employee is clocked into right now, whichever day it was opened on. */
export async function openEntryFor(tx: Tx, businessId: string, employeeId: string): Promise<TimeEntryView | null> {
  const { rows } = await tx.execute(sql`
    ${entryQuery}
    where e.business_id = ${businessId} and e.employee_id = ${employeeId} and e.status = 'open'
  `);
  return rows[0] ? toView(rows[0]) : null;
}

/**
 * A clock-in asked for by employee id rather than by session — the kiosk's
 * door (§3b.4). The caller has already established who is asking and holds
 * the tenant transaction; what it may not do is choose: the entry binds to
 * the employee's one startable shift at this location, the earliest when
 * several overlap, and is unscheduled work at the kiosk's location otherwise.
 * `createdByUserId` is the employee's own login when they have one, the same
 * as a portal clock-in, because the kiosk records where it came from only in
 * columns that already exist.
 */
export async function clockInForEmployee(
  tx: Tx,
  input: { businessId: string; employeeId: string; locationId: string; createdByUserId: string | null },
): Promise<{ entry: TimeEntryView } | { error: ClockError }> {
  const { businessId, employeeId, locationId } = input;
  const disabled = requireAttendanceEnabled();
  if (disabled) return disabled;
  if (await hasOpenEntry(tx, businessId, employeeId)) return { error: 'already_clocked_in' };

  const now = Date.now();
  const startable = (await listPublishedShifts(tx, businessId, {
    from: new Date(now - SHIFT_LOOKUP_MS),
    to: new Date(now + SHIFT_LOOKUP_MS),
    employeeId,
    locationIds: [locationId],
  })).filter((shift) => inClockInWindow(shift, now))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const target = startable.length > 0
    ? targetOf(startable[0])
    : await unscheduledTarget(tx, businessId, employeeId, locationId);
  if ('error' in target) return target;
  return insertEntry(tx, businessId, employeeId, target, null, input.createdByUserId);
}

/** The kiosk's clock-out: closes the employee's open entry, survives expiry like the portal's. */
export async function clockOutForEmployee(
  tx: Tx,
  input: { businessId: string; employeeId: string },
): Promise<{ entry: TimeEntryView } | { error: ClockError }> {
  const disabled = requireAttendanceEnabled();
  if (disabled && !await hasOpenEntry(tx, input.businessId, input.employeeId)) return disabled;
  return closeEntry(tx, input.businessId, input.employeeId, null);
}

/** The employee portal's attendance screen: today in the tenant's zone. */
export async function getMyToday(request: OwnerRequest): Promise<MyToday | { error: ClockError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const coreDenied = requireAttendanceCore();
    const timeZone = await tenantTimeZone(tx, access.businessId);
    const now = new Date();
    const day = tenantDay(now, timeZone);
    const date = localParts(now, timeZone).date;
    const places = coreDenied ? [] : await ownLocations(tx, access.businessId, access.employeeId);
    const open = await Promise.all(places.map((place) => phoneClockOpenAt(tx, access.businessId, place.id, date)));
    const locations = places.filter((_, i) => open[i]);
    const disabled = coreDenied ?? (locations.length === 0 ? { error: 'clock_in_disabled' as const } : null);
    if (disabled && !await hasOpenEntry(tx, access.businessId, access.employeeId)) return disabled;
    const shifts = disabled ? [] : await listPublishedShifts(tx, access.businessId, {
      from: day.from,
      to: day.to,
      employeeId: access.employeeId,
      locationIds: locations.map((place) => place.id),
    });

    // Today's entries, plus an open one whenever it was started: a night shift
    // is clocked into yesterday and closed today, and that entry is the one
    // the button has to offer to close.
    const { rows } = await tx.execute(sql`
      ${entryQuery}
      where e.business_id = ${access.businessId}
        and e.employee_id = ${access.employeeId}
        and e.status <> 'voided'
        and (${disabled === null} or e.status = 'open')
        and (
          e.status = 'open'
          or e.shift_id = any(${sql.param(shifts.map(shift => shift.shiftId))}::uuid[])
          or (e.clocked_in_at >= ${day.from.toISOString()}::timestamptz
              and e.clocked_in_at < ${day.to.toISOString()}::timestamptz)
        )
      order by e.clocked_in_at desc, e.id desc
    `);
    const entries = rows.map(toView);

    return {
      open: entries.find((entry) => entry.status === 'open') ?? null,
      shifts: shifts.map((shift) => ({
        ...shift,
        entries: entries.filter((entry) => entry.shiftId === shift.shiftId),
        startable: inClockInWindow(shift, now.getTime()),
      })),
      locations,
      timeZone,
    };
  });
}

/**
 * Starts an entry, against one of today's shifts or as unscheduled work.
 *
 * `clocked_in_at` is the database's `now`, not the browser's clock: the one
 * number a working-time record is judged on cannot come from the device being
 * held by the person it is about.
 */
export async function clockIn(
  request: OwnerRequest,
  input: unknown,
): Promise<{ entry: TimeEntryView } | { error: ClockError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = clockInInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { shiftId, locationId, note } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    if (await hasOpenEntry(tx, access.businessId, access.employeeId)) {
      return { error: 'already_clocked_in' as ClockError };
    }

    const target = shiftId === null
      ? await unscheduledTarget(tx, access.businessId, access.employeeId, locationId)
      : await scheduledTarget(tx, access.businessId, access.employeeId, shiftId);
    if ('error' in target) return target;
    const date = localParts(new Date(), await tenantTimeZone(tx, access.businessId)).date;
    const sourceDenied = await requireEmployeeClock(tx, access.businessId, target.locationId, date);
    if (sourceDenied) return sourceDenied;
    return insertEntry(tx, access.businessId, access.employeeId, target, note, access.userId);
  });
}

/**
 * Closes the caller's open entry. Nothing else about it changes: an employee
 * cannot move the times they clocked, only add what they wanted to say about
 * them, and only when they have something to say.
 */
export async function clockOut(
  request: OwnerRequest,
  input: unknown,
): Promise<{ entry: TimeEntryView } | { error: ClockError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = clockOutInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    // Closing existing work must remain possible after subscription expiry.
    const disabled = requireAttendanceCore();
    if (disabled && !await hasOpenEntry(tx, access.businessId, access.employeeId)) return disabled;

    return closeEntry(tx, access.businessId, access.employeeId, parsed.data.note);
  });
}
