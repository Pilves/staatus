import { and, asc, desc, eq, inArray, isNull, gte, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { timeEntry, timeEntryCorrection, employee, location, user } from '../../../db/schema/index';
import {
  inLocationScope,
  readableEmployee,
  tenantStaffAccess,
  type OwnerAccessError,
  type OwnerRequest,
  type TenantStaffAccess,
} from '../../../lib/auth/tenant-access';
import { inClosedPayrollPeriod, listPublishedShifts, phoneClockOpenAt, type ScheduledShift } from '../../scheduling/server/attendance-read';
import { uuidPattern } from '../../../lib/people/input';
import type { Tx } from '../../../db/tx';
import { requireAttendanceCore } from './module-gate';
import { AUTO_CLOSE_AFTER_HOURS } from './limits';
import { employeeAccess, type EmployeeIdentity } from '@/lib/auth/employee-access';
import { tenantTimeZone } from '@/modules/scheduling/server/attendance-read';
import { fromLocal, localParts } from '@/modules/scheduling/rules/zoned';
import type { EntryStatus } from './types';

// Employee and manager corrections on time entries (`docs/design/time-and-attendance.md` §2
// "Manager"). Every operation here writes one `attendance.time_entry_correction`
// row: who, when, why, and the before/after pair. That table is append-only —
// nothing in this module, or anywhere else in the application, updates or
// deletes one, because an audit that can be rewritten is not an audit.
//
// Scheduling is reached only through `modules/scheduling/server/attendance-read.ts`
// (AGENTS.md "Module isolation"), and `pay_rate` is neither read nor written.

export type EntryKind = 'scheduled' | 'unscheduled';
export type CorrectionKind = 'create' | 'edit' | 'void' | 'auto_close';

/**
 * - `attendance_disabled` — the tenant has not enabled the module.
 * - `unknown_employee` — no such employee in this tenant.
 * - `invalid_range` — the clock-out would not be after the clock-in.
 * - `entry_voided` — a voided entry is history; it is never edited again.
 * - `entry_open` — the entry has no clock-out yet. `time_entry_open_clock_out_ck`
 *   ties `status = 'open'` to a null `clocked_out_at`, so an open entry cannot
 *   become `voided`: correct it with a clock-out first, then void it.
 * - `period_closed` — the time, before or after the change, lies in a payroll
 *   period the owner closed (ADR 0041); reopening it on Payroll allows it again.
 * - `shift_not_mine` / `shift_not_now` / `shift_has_entry` / `clock_in_disabled`
 *   — an employee-added entry names a shift that is not their published one,
 *   has not ended, already has an entry, or is at a location whose phone
 *   clocks were off that day (ADR 0054 amendment).
 */
export type CorrectionError =
  | OwnerAccessError
  | 'invalid_request'
  | 'invalid_id'
  | 'attendance_disabled' | 'subscription_required'
  | 'unknown_employee'
  | 'invalid_range'
  | 'entry_voided'
  | 'entry_open'
  | 'period_closed' | 'edit_window_closed' | 'future_time' | 'duration_exceeded' | 'entry_overlap'
  | 'shift_not_mine' | 'shift_not_now' | 'shift_has_entry' | 'clock_in_disabled';

/** One `attendance.time_entry` row as the manager surface reads it back. */
export type EntryView = {
  id: string;
  employeeId: string;
  locationId: string;
  kind: EntryKind;
  status: EntryStatus;
  shiftId: string | null;
  /** ISO 8601 instants; both null exactly when `kind = 'unscheduled'`. */
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  clockedInAt: string;
  clockedOutAt: string | null;
};

/** One audit row. Flat like the columns it mirrors — WP9 renders the pairs. */
export type CorrectionView = {
  id: string;
  kind: CorrectionKind;
  reason: string;
  correctedAt: string;
  /**
   * The author's email: the only human-readable identity `public.user` carries
   * (it has no name columns). Null for `auto_close`, which no user performs.
   */
  correctedBy: string | null;
  employeeEdited: boolean;
  /** The `create` row of an entry the employee added themselves. */
  employeeAdded: boolean;
  beforeClockedInAt: string | null;
  beforeClockedOutAt: string | null;
  beforeStatus: EntryStatus | null;
  afterClockedInAt: string | null;
  afterClockedOutAt: string | null;
  afterStatus: EntryStatus | null;
};

const uuidValue = z.string().regex(uuidPattern);
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
// Required for every manager kind: a correction nobody explained is an audit
// row that answers "who" and not "why".
const reason = z.string().max(500).transform((value) => value.trim())
  .refine((value) => value.length > 0);

const createInput = z.object({
  employeeId: uuidValue,
  locationId: uuidValue,
  clockedInAt: instant,
  clockedOutAt: instant,
  shiftId: uuidValue.nullable().default(null),
  reason,
}).strict();

// Both optional, at least one present: a correction that changes nothing would
// still append an audit row, which is noise in the one place that must stay
// readable.
const correctInput = z.object({
  clockedInAt: instant.optional(),
  clockedOutAt: instant.optional(),
  reason,
}).strict().refine((value) => value.clockedInAt !== undefined || value.clockedOutAt !== undefined);

const voidInput = z.object({ reason }).strict();

// An employee adds times only to their own published shift: the shift gives
// the location and the scheduled snapshot, so neither is the caller's to name.
const createMineInput = z.object({
  shiftId: uuidValue,
  clockedInAt: instant,
  clockedOutAt: instant,
  reason,
}).strict();

const entryColumns = {
  id: timeEntry.id,
  employeeId: timeEntry.employeeId,
  locationId: timeEntry.locationId,
  kind: timeEntry.kind,
  status: timeEntry.status,
  shiftId: timeEntry.shiftId,
  scheduledStartAt: timeEntry.scheduledStartAt,
  scheduledEndAt: timeEntry.scheduledEndAt,
  clockedInAt: timeEntry.clockedInAt,
  clockedOutAt: timeEntry.clockedOutAt,
};

type EntryRow = Omit<EntryView, 'scheduledStartAt' | 'scheduledEndAt' | 'clockedInAt' | 'clockedOutAt'> & {
  scheduledStartAt: Date | null;
  scheduledEndAt: Date | null;
  clockedInAt: Date;
  clockedOutAt: Date | null;
};

const view = (row: EntryRow): EntryView => ({
  ...row,
  scheduledStartAt: row.scheduledStartAt?.toISOString() ?? null,
  scheduledEndAt: row.scheduledEndAt?.toISOString() ?? null,
  clockedInAt: row.clockedInAt.toISOString(),
  clockedOutAt: row.clockedOutAt?.toISOString() ?? null,
});

/**
 * The entry this caller may act on, locked for the rest of the transaction.
 *
 * `for update` for the same reason `lockShift` takes the shift row: reading the
 * before-values and writing the after-values is a read-then-write, and two
 * managers correcting the same entry at once would otherwise both record the
 * same "before" and leave an audit chain that never happened.
 *
 * RLS answers "is it this tenant's" by returning nothing; the location scope
 * answers "is it this manager's" with `forbidden`, so a manager learns the
 * request was denied rather than that the row vanished.
 */
async function lockEntry(
  tx: Tx,
  access: TenantStaffAccess,
  entryId: string,
): Promise<{ entry: EntryRow } | { error: CorrectionError }> {
  const [entry] = await tx.select(entryColumns).from(timeEntry)
    .where(and(eq(timeEntry.id, entryId), eq(timeEntry.businessId, access.businessId)))
    .for('update');
  if (!entry) return { error: 'not_found' };
  if (!inLocationScope(access, entry.locationId)) return { error: 'forbidden' };
  return { entry };
}

/** A shift starts and ends on its own day; a day either side covers an overnight one. */
const shiftSearchMs = 86_400_000;

/**
 * A time entry the manager writes by hand — the shift somebody worked without
 * clocking in, or the one the tablet missed.
 *
 * It is created closed: `clockedOutAt` is required, and
 * `time_entry_open_clock_out_ck` ties `status = 'open'` to a null clock-out. A
 * manager-created entry is a record of work that finished, never a clock-in on
 * somebody's behalf — that is the employee's own `clockIn`.
 *
 * With a `shiftId` the scheduled window is snapshotted onto the entry so
 * variance survives a republish (WP1's contract), and the shift must be a
 * published one of that employee at that location: an id that resolves to
 * nothing is a request that meant something the schedule does not contain, so
 * it is refused rather than silently stored as unscheduled.
 */
export async function createEntry(
  request: OwnerRequest,
  input: unknown,
): Promise<{ entry: EntryView } | { error: CorrectionError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = createInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { employeeId, locationId, clockedInAt, clockedOutAt, shiftId, reason } = parsed.data;
  if (clockedOutAt <= clockedInAt) return { error: 'invalid_range' };
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable === 'not_found') return { error: 'unknown_employee' as const };
    if (readable === 'forbidden') return { error: 'forbidden' as const };
    if (await inClosedPayrollPeriod(tx, access.businessId, { locationId, from: clockedInAt, to: clockedOutAt })) {
      return { error: 'period_closed' as const };
    }

    let shift: { id: string; start: Date; end: Date } | null = null;
    if (shiftId !== null) {
      const shifts = await listPublishedShifts(tx, access.businessId, {
        from: new Date(clockedInAt.getTime() - shiftSearchMs),
        to: new Date(clockedOutAt.getTime() + shiftSearchMs),
        employeeId,
        locationIds: [locationId],
      });
      const match = shifts.find((shift) => shift.shiftId === shiftId);
      if (!match) return { error: 'invalid_request' as const };
      shift = { id: shiftId, start: new Date(match.startsAt), end: new Date(match.endsAt) };
    }
    return insertClosedEntry(tx, access.businessId, access.userId, { employeeId, locationId, shift, clockedInAt, clockedOutAt }, reason);
  });
}

/**
 * The one write a hand-made entry is, a manager's or the employee's own:
 * closed, with the shift's window snapshotted when it names one, and its
 * `create` audit row in the same transaction.
 */
async function insertClosedEntry(
  tx: Tx,
  businessId: string,
  userId: string,
  entry: { employeeId: string; locationId: string; shift: { id: string; start: Date; end: Date } | null; clockedInAt: Date; clockedOutAt: Date },
  reason: string,
): Promise<{ entry: EntryView }> {
  const [created] = await tx.insert(timeEntry).values({
    businessId,
    employeeId: entry.employeeId,
    locationId: entry.locationId,
    kind: entry.shift === null ? 'unscheduled' : 'scheduled',
    status: 'closed',
    shiftId: entry.shift?.id ?? null,
    scheduledStartAt: entry.shift?.start ?? null,
    scheduledEndAt: entry.shift?.end ?? null,
    clockedInAt: entry.clockedInAt,
    clockedOutAt: entry.clockedOutAt,
    createdByUserId: userId,
  }).returning(entryColumns);

  // Same transaction as the entry: an entry with no audit row never exists.
  await tx.insert(timeEntryCorrection).values({
    businessId,
    timeEntryId: created.id,
    kind: 'create',
    correctedByUserId: userId,
    reason,
    afterClockedInAt: created.clockedInAt,
    afterClockedOutAt: created.clockedOutAt,
    afterStatus: created.status,
  });
  return { entry: view(created) };
}

/**
 * Moves an entry's clock-in, its clock-out, or both.
 *
 * Giving an open entry a clock-out closes it: that is one correction of kind
 * `edit` whose after-status is `closed`, not a second operation. Nothing here
 * reopens a closed entry — omitting `clockedOutAt` leaves it as it was.
 */
export async function correctEntry(
  request: OwnerRequest,
  entryId: string,
  input: unknown,
): Promise<{ entry: EntryView } | { error: CorrectionError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(entryId)) return { error: 'invalid_id' };
  const parsed = correctInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const found = await lockEntry(tx, access, entryId);
    if ('error' in found) return found;
    const { entry } = found;
    return applyCorrection(tx, access.businessId, access.userId, entry, parsed.data);
  });
}

/** Shared payroll checks and append-only write for manager and employee edits. */
async function applyCorrection(tx: Tx, businessId: string, userId: string, entry: EntryRow, input: z.output<typeof correctInput>) {
  const entryId = entry.id;
  if (entry.status === 'voided') return { error: 'entry_voided' as const };

  const clockedInAt = input.clockedInAt ?? entry.clockedInAt;
  const clockedOutAt = input.clockedOutAt ?? entry.clockedOutAt;
  if (clockedOutAt !== null && clockedOutAt <= clockedInAt) {
    return { error: 'invalid_range' as const };
  }
  // Neither out of a closed period nor into one; an open entry reaches to now.
  for (const [from, to] of [[entry.clockedInAt, entry.clockedOutAt], [clockedInAt, clockedOutAt]] as const) {
    if (await inClosedPayrollPeriod(tx, businessId, { locationId: entry.locationId, from, to: to ?? new Date() })) {
      return { error: 'period_closed' as const };
    }
  }

  const [updated] = await tx.update(timeEntry)
    .set({ clockedInAt, clockedOutAt, status: clockedOutAt === null ? 'open' : 'closed' })
    .where(and(eq(timeEntry.id, entryId), eq(timeEntry.businessId, businessId)))
    .returning(entryColumns);

  await tx.insert(timeEntryCorrection).values({
    businessId,
    timeEntryId: entryId,
    kind: 'edit',
    correctedByUserId: userId,
    reason: input.reason,
    beforeClockedInAt: entry.clockedInAt,
    beforeClockedOutAt: entry.clockedOutAt,
    beforeStatus: entry.status,
    afterClockedInAt: updated.clockedInAt,
    afterClockedOutAt: updated.clockedOutAt,
    afterStatus: updated.status,
  });
  return { entry: view(updated) };
}

/** Local midnight six days before the tenant's today: ADR 0054's seven days, including today. */
function recentStart(now: Date, zone: string): Date {
  const date = localParts(now, zone).date;
  return fromLocal(new Date(Date.parse(`${date}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10), 0, zone);
}

/**
 * Locks the caller's employee row, so their own writes to different entries
 * are serialized before overlap is tested, and answers the database's clock:
 * the limits are judged on it, never on the phone. Null when the row is gone.
 */
async function lockSelf(tx: Tx, access: EmployeeIdentity): Promise<Date | null> {
  const [person] = await tx.select({ id: employee.id }).from(employee).where(and(eq(employee.businessId, access.businessId), eq(employee.id, access.employeeId), eq(employee.userId, access.userId), isNull(employee.erasedAt))).for('update');
  if (!person) return null;
  const { rows } = await tx.execute(sql`select extract(epoch from now()) as seconds`);
  return new Date(Number(rows[0].seconds) * 1000);
}

/** Whether `[start, end)` overlaps another non-voided entry of the caller's; an open one reaches to now. */
async function overlapsOwnEntry(tx: Tx, access: EmployeeIdentity, exceptId: string | null, start: Date, end: Date, now: Date): Promise<boolean> {
  // ponytail: lock this employee's history to order the overlap check with
  // manager edits; replace with a shared per-employee lock if history grows large.
  await tx.execute(sql`select id from attendance.time_entry
    where business_id=${access.businessId} and employee_id=${access.employeeId} and id is distinct from ${exceptId}::uuid and status<>'voided'
    order by id for update`);
  const overlap = await tx.execute(sql`select 1 from attendance.time_entry e
    where e.business_id=${access.businessId} and e.employee_id=${access.employeeId} and e.id is distinct from ${exceptId}::uuid and e.status<>'voided'
      and tstzrange(e.clocked_in_at, coalesce(e.clocked_out_at, greatest(e.clocked_in_at, ${now.toISOString()}::timestamptz)), '[)') &&
          tstzrange(${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz, '[)') limit 1`);
  return overlap.rows.length > 0;
}

/** An employee may correct only their own recent entry. */
export async function correctMyEntry(request: OwnerRequest, entryId: string, input: unknown): Promise<{ entry: EntryView } | { error: CorrectionError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(entryId)) return { error: 'not_found' };
  const parsed = correctInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async tx => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const now = await lockSelf(tx, access);
    if (!now) return { error: 'not_found' as const };
    const [entry] = await tx.select(entryColumns).from(timeEntry).where(and(eq(timeEntry.businessId, access.businessId), eq(timeEntry.id, entryId), eq(timeEntry.employeeId, access.employeeId))).for('update');
    if (!entry) return { error: 'not_found' as const };
    if (entry.status === 'voided') return { error: 'entry_voided' as const };
    const zone = await tenantTimeZone(tx, access.businessId);
    if (entry.clockedInAt < recentStart(now, zone)) return { error: 'edit_window_closed' as const };
    if (entry.status === 'open' && parsed.data.clockedOutAt !== undefined) return { error: 'entry_open' as const };
    const start = parsed.data.clockedInAt ?? entry.clockedInAt;
    const end = parsed.data.clockedOutAt ?? entry.clockedOutAt;
    if (start > now || (end && end > now)) return { error: 'future_time' as const };
    if (end && end <= start) return { error: 'invalid_range' as const };
    if ((end ?? now).getTime() - start.getTime() > AUTO_CLOSE_AFTER_HOURS * 60 * 60_000) return { error: 'duration_exceeded' as const };
    if (await overlapsOwnEntry(tx, access, entryId, start, end ?? now, now)) return { error: 'entry_overlap' as const };
    return applyCorrection(tx, access.businessId, access.userId, entry, parsed.data);
  });
}

/**
 * An employee adds the times of their own recent published shift that has no
 * entry (ADR 0054 amendment): the manager's `createEntry` under the
 * employee-edit limits. The shift names the location and the scheduled
 * snapshot; the `create` audit row names the employee, which is what the
 * manager sees as "Added by employee".
 */
export async function createMyEntry(request: OwnerRequest, input: unknown): Promise<{ entry: EntryView } | { error: CorrectionError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = createMineInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { shiftId, clockedInAt: start, clockedOutAt: end, reason } = parsed.data;
  return withTenantContext(access.businessId, async tx => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const now = await lockSelf(tx, access);
    if (!now) return { error: 'not_found' as const };
    const zone = await tenantTimeZone(tx, access.businessId);
    const since = recentStart(now, zone);
    // A week either side, so a shift refused for when it is reads as that, not as somebody else's.
    const shift = (await listPublishedShifts(tx, access.businessId, {
      from: new Date(since.getTime() - 7 * 86_400_000),
      to: new Date(now.getTime() + 7 * 86_400_000),
      employeeId: access.employeeId,
    })).find(candidate => candidate.shiftId === shiftId);
    if (!shift) return { error: 'shift_not_mine' as const };
    const scheduled = { id: shift.shiftId, start: new Date(shift.startsAt), end: new Date(shift.endsAt) };
    if (scheduled.start < since || start < since) return { error: 'edit_window_closed' as const };
    if (scheduled.end > now) return { error: 'shift_not_now' as const };
    if (!await phoneClockOpenAt(tx, access.businessId, shift.locationId, localParts(scheduled.start, zone).date)) {
      return { error: 'clock_in_disabled' as const };
    }
    if (end > now) return { error: 'future_time' as const };
    if (end <= start) return { error: 'invalid_range' as const };
    if (end.getTime() - start.getTime() > AUTO_CLOSE_AFTER_HOURS * 60 * 60_000) return { error: 'duration_exceeded' as const };
    // Any entry on the shift, voided too: a voided one is the manager's answer, and an existing one is edited instead.
    const [taken] = await tx.select({ id: timeEntry.id }).from(timeEntry)
      .where(and(eq(timeEntry.businessId, access.businessId), eq(timeEntry.employeeId, access.employeeId), eq(timeEntry.shiftId, shiftId))).limit(1);
    if (taken) return { error: 'shift_has_entry' as const };
    if (await overlapsOwnEntry(tx, access, null, start, end, now)) return { error: 'entry_overlap' as const };
    if (await inClosedPayrollPeriod(tx, access.businessId, { locationId: shift.locationId, from: start, to: end })) {
      return { error: 'period_closed' as const };
    }
    return insertClosedEntry(tx, access.businessId, access.userId, {
      employeeId: access.employeeId, locationId: shift.locationId, shift: scheduled, clockedInAt: start, clockedOutAt: end,
    }, reason);
  });
}

/**
 * The caller's published shifts of the last seven local days that ended with
 * no time recorded: no entry carries the shift, voided or not, and no counted
 * entry covers any of its time (a republish gives a shift a new id, so the id
 * alone would list work that was clocked). A day when phone clocks were off at
 * the shift's location misses nothing: that work is paid from the schedule.
 */
async function missingShifts(tx: Tx, access: EmployeeIdentity, since: Date, now: Date, zone: string): Promise<ScheduledShift[]> {
  const ended = (await listPublishedShifts(tx, access.businessId, { from: since, to: now, employeeId: access.employeeId }))
    .filter(shift => new Date(shift.startsAt) >= since && new Date(shift.endsAt) <= now);
  if (ended.length === 0) return [];
  const entries = await tx.select({ shiftId: timeEntry.shiftId, status: timeEntry.status, clockedInAt: timeEntry.clockedInAt, clockedOutAt: timeEntry.clockedOutAt })
    .from(timeEntry)
    .where(and(eq(timeEntry.businessId, access.businessId), eq(timeEntry.employeeId, access.employeeId), or(
      inArray(timeEntry.shiftId, ended.map(shift => shift.shiftId)),
      sql`${timeEntry.status} <> 'voided' and coalesce(${timeEntry.clockedOutAt}, now()) > ${since.toISOString()}::timestamptz`,
    )));
  const phones = new Map<string, boolean>();
  const missing: ScheduledShift[] = [];
  for (const shift of ended) {
    const start = new Date(shift.startsAt), end = new Date(shift.endsAt);
    if (entries.some(entry => entry.shiftId === shift.shiftId
      || (entry.status !== 'voided' && entry.clockedInAt < end && (entry.clockedOutAt ?? now) > start))) continue;
    const date = localParts(start, zone).date, key = `${shift.locationId} ${date}`;
    if (!phones.has(key)) phones.set(key, await phoneClockOpenAt(tx, access.businessId, shift.locationId, date));
    if (phones.get(key)) missing.push(shift);
  }
  return missing;
}

/** Recent personal entries, including unassigned and overnight work, and the recent shifts that have none. */
export async function listMyRecentEntries(request: OwnerRequest) {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async tx => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const timeZone = await tenantTimeZone(tx, access.businessId);
    const now = new Date();
    const since = recentStart(now, timeZone);
    const rows = await tx.select({ ...entryColumns, locationName: location.name }).from(timeEntry)
      .innerJoin(location, and(eq(location.id, timeEntry.locationId), eq(location.businessId, timeEntry.businessId)))
      .innerJoin(employee, and(eq(employee.id, timeEntry.employeeId), eq(employee.businessId, timeEntry.businessId)))
      .where(and(eq(timeEntry.businessId, access.businessId), eq(timeEntry.employeeId, access.employeeId), eq(employee.userId, access.userId), isNull(employee.erasedAt), gte(timeEntry.clockedInAt, since), lte(timeEntry.clockedInAt, sql`now()`)))
      .orderBy(desc(timeEntry.clockedInAt), desc(timeEntry.id));
    return {
      timeZone,
      entries: rows.map(row => ({ ...view(row), locationName: row.locationName })),
      missing: await missingShifts(tx, access, since, now, timeZone),
    };
  });
}

/**
 * Takes an entry out of every total without deleting it (§1: `voided` keeps the
 * row). The reports exclude it and still list it, and this audit row is what
 * explains it months later.
 */
export async function voidEntry(
  request: OwnerRequest,
  entryId: string,
  input: unknown,
): Promise<{ entry: EntryView } | { error: CorrectionError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(entryId)) return { error: 'invalid_id' };
  const parsed = voidInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const found = await lockEntry(tx, access, entryId);
    if ('error' in found) return found;
    const { entry } = found;
    if (entry.status === 'voided') return { error: 'entry_voided' as const };
    // Voiding would break `time_entry_open_clock_out_ck` while the clock-out is
    // null, so the shift has to be closed with a correction first.
    if (entry.status === 'open') return { error: 'entry_open' as const };
    if (await inClosedPayrollPeriod(tx, access.businessId, {
      locationId: entry.locationId, from: entry.clockedInAt, to: entry.clockedOutAt ?? new Date(),
    })) return { error: 'period_closed' as const };

    const [voided] = await tx.update(timeEntry)
      .set({ status: 'voided' })
      .where(and(eq(timeEntry.id, entryId), eq(timeEntry.businessId, access.businessId)))
      .returning(entryColumns);

    await tx.insert(timeEntryCorrection).values({
      businessId: access.businessId,
      timeEntryId: entryId,
      kind: 'void',
      correctedByUserId: access.userId,
      reason: parsed.data.reason,
      beforeClockedInAt: entry.clockedInAt,
      beforeClockedOutAt: entry.clockedOutAt,
      beforeStatus: entry.status,
      // A void moves no clock; the pair is what the entry still reads as.
      afterClockedInAt: voided.clockedInAt,
      afterClockedOutAt: voided.clockedOutAt,
      afterStatus: voided.status,
    });
    return { entry: view(voided) };
  });
}

/** One entry's audit, oldest first. Owner surface: it names who corrected what. */
export async function listCorrections(
  request: OwnerRequest,
  entryId: string,
): Promise<{ corrections: CorrectionView[] } | { error: CorrectionError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(entryId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceCore();
    if (disabled) return disabled;
    const [entry] = await tx.select({ locationId: timeEntry.locationId, employeeId: timeEntry.employeeId }).from(timeEntry)
      .where(and(eq(timeEntry.id, entryId), eq(timeEntry.businessId, access.businessId)));
    if (!entry) return { error: 'not_found' as const };
    if (!inLocationScope(access, entry.locationId)) return { error: 'forbidden' as const };

    const rows = await tx.select({
      id: timeEntryCorrection.id,
      kind: timeEntryCorrection.kind,
      reason: timeEntryCorrection.reason,
      correctedAt: timeEntryCorrection.correctedAt,
      correctedBy: user.email,
      employeeEdited: sql<boolean>`coalesce(${timeEntryCorrection.kind} = 'edit' and ${timeEntryCorrection.correctedByUserId} = (select user_id from public.employee where id = ${entry.employeeId} and business_id = ${access.businessId}), false)`,
      employeeAdded: sql<boolean>`coalesce(${timeEntryCorrection.kind} = 'create' and ${timeEntryCorrection.correctedByUserId} = (select user_id from public.employee where id = ${entry.employeeId} and business_id = ${access.businessId}), false)`,
      beforeClockedInAt: timeEntryCorrection.beforeClockedInAt,
      beforeClockedOutAt: timeEntryCorrection.beforeClockedOutAt,
      beforeStatus: timeEntryCorrection.beforeStatus,
      afterClockedInAt: timeEntryCorrection.afterClockedInAt,
      afterClockedOutAt: timeEntryCorrection.afterClockedOutAt,
      afterStatus: timeEntryCorrection.afterStatus,
    })
      .from(timeEntryCorrection)
      // Left: `auto_close` has no author, and erasure may yet null one.
      .leftJoin(user, eq(user.id, timeEntryCorrection.correctedByUserId))
      .where(and(
        eq(timeEntryCorrection.timeEntryId, entryId),
        eq(timeEntryCorrection.businessId, access.businessId),
      ))
      .orderBy(asc(timeEntryCorrection.correctedAt), asc(timeEntryCorrection.id));

    return {
      corrections: rows.map((row) => ({
        ...row,
        correctedAt: row.correctedAt.toISOString(),
        beforeClockedInAt: row.beforeClockedInAt?.toISOString() ?? null,
        beforeClockedOutAt: row.beforeClockedOutAt?.toISOString() ?? null,
        afterClockedInAt: row.afterClockedInAt?.toISOString() ?? null,
        afterClockedOutAt: row.afterClockedOutAt?.toISOString() ?? null,
      })),
    };
  });
}
