import { localParts } from '../../scheduling/rules/zoned';
import type {
  AttendanceShift,
  AttendanceStatus,
  DayRow,
  PeriodRow,
  TimeEntry,
} from './types';

/**
 * Actual worked time against the schedule (T&A design §2 "Reports").
 *
 * Pure: the only import is the tenant-zone date helper the scheduling rules
 * already use, because a calendar date in the tenant's zone is date arithmetic
 * and not a table join (accepted decision 7). Nothing here reads a clock, a
 * database or an environment variable — "now" is a parameter, or an open entry
 * could never be tested.
 */
const MINUTE_MS = 60_000;

/**
 * Applied to the late / early-leave *label* only (accepted decision 5).
 * `scheduledMinutes`, `actualMinutes` and `varianceMinutes` are the raw
 * elapsed minutes: no grace subtracted, no rounding to payroll increments.
 */
export const GRACE_MINUTES = 5;

/**
 * Whole minutes from a millisecond total, rounded once per total rather than
 * per interval, so a day split by a break reports the same minutes as the same
 * day worked straight through. This is not payroll rounding — the field is
 * minutes, and clock-ins carry seconds.
 */
const toMinutes = (ms: number): number => Math.round(ms / MINUTE_MS);

/**
 * Voided entries are excluded from every sum but stay on the row (§2).
 * Exported because the CSV's clock span has to be the same set of entries the
 * minutes were summed from (`modules/attendance/server/export.ts`).
 */
export const counts = (entry: TimeEntry): boolean => entry.status !== 'voided';

/** An open entry is still running, so it is worth its time up to `now`. */
const elapsedMs = (entry: TimeEntry, now: Date): number =>
  Math.max(0, (entry.clockedOutAt ?? now).getTime() - entry.clockedInAt.getTime());

const byStart = (a: AttendanceShift, b: AttendanceShift): number =>
  a.start.getTime() - b.start.getTime();

const byClockIn = (a: TimeEntry, b: TimeEntry): number =>
  a.clockedInAt.getTime() - b.clockedInAt.getTime();

/**
 * The one label the day view prints, in precedence order. An open entry beats
 * everything: until the employee clocks out, whether they left early is not
 * yet a fact. `counted` never contains a voided entry. A shift with no entry
 * that starts after `now` is `upcoming`, not `absent`.
 */
function statusFor(shifts: AttendanceShift[], counted: TimeEntry[], now: Date): AttendanceStatus {
  if (counted.some((e) => e.status === 'open')) return 'in_progress';
  if (shifts.length === 0) return 'unscheduled';
  // Nobody can have missed a shift that has not begun.
  if (counted.length === 0) {
    return Math.min(...shifts.map((s) => s.start.getTime())) > now.getTime() ? 'upcoming' : 'absent';
  }

  const grace = GRACE_MINUTES * MINUTE_MS;
  const scheduledStart = Math.min(...shifts.map((s) => s.start.getTime()));
  const scheduledEnd = Math.max(...shifts.map((s) => s.end.getTime()));
  const firstIn = Math.min(...counted.map((e) => e.clockedInAt.getTime()));
  // No open entries here, so every `clockedOutAt` is set; the fallback only
  // satisfies the type.
  const lastOut = Math.max(...counted.map((e) => (e.clockedOutAt ?? e.clockedInAt).getTime()));

  if (firstIn > scheduledStart + grace) return 'late';
  if (lastOut < scheduledEnd - grace) return 'early_leave';
  return 'present';
}

type Group = Pick<
  DayRow,
  'date' | 'employeeId' | 'employeeName' | 'locationId' | 'locationName' | 'shifts' | 'entries'
>;

const groupKey = (date: string, employeeId: string, locationId: string): string =>
  `${date}\u0000${employeeId}\u0000${locationId}`;

function summariseGroup(group: Group, now: Date): DayRow {
  const shifts = [...group.shifts].sort(byStart);
  const entries = [...group.entries].sort(byClockIn);
  const counted = entries.filter(counts);

  const scheduledMinutes = toMinutes(
    shifts.reduce((ms, s) => ms + Math.max(0, s.end.getTime() - s.start.getTime()), 0),
  );
  const actualMinutes = toMinutes(counted.reduce((ms, e) => ms + elapsedMs(e, now), 0));

  return {
    date: group.date,
    employeeId: group.employeeId,
    employeeName: group.employeeName,
    locationId: group.locationId,
    locationName: group.locationName,
    shifts,
    entries,
    scheduledMinutes,
    actualMinutes,
    varianceMinutes: actualMinutes - scheduledMinutes,
    status: statusFor(shifts, counted, now),
    // A void is itself a correction, so voided entries count here.
    corrected: entries.some((e) => e.corrected),
  };
}

/**
 * Pairs entries to the shifts they were clocked against and folds both into one
 * row per employee, tenant-zone date and location.
 *
 * An entry is paired by `shiftId` alone, against the shifts the caller handed
 * in: an entry whose shift is not in that list (superseded period, a shift the
 * scope does not cover) lands on its own row as `unscheduled`. A paired entry
 * takes its shift's date, so a night shift and the clock-out that follows it
 * after midnight stay on one row.
 *
 * `now` is what an open entry is measured to and must be supplied by the
 * caller; `timeZone` is the tenant's.
 */
export function pairEntries(
  shifts: AttendanceShift[],
  entries: TimeEntry[],
  timeZone: string,
  now: Date,
): DayRow[] {
  const groups = new Map<string, Group>();

  const group = (
    date: string,
    employeeId: string,
    employeeName: string,
    locationId: string,
    locationName: string,
  ): Group => {
    const key = groupKey(date, employeeId, locationId);
    let existing = groups.get(key);
    if (!existing) {
      existing = { date, employeeId, employeeName, locationId, locationName, shifts: [], entries: [] };
      groups.set(key, existing);
    }
    return existing;
  };

  const shiftById = new Map<string, AttendanceShift>();
  for (const shift of shifts) {
    shiftById.set(shift.shiftId, shift);
    const date = localParts(shift.start, timeZone).date;
    group(date, shift.employeeId, shift.employeeName, shift.locationId, shift.locationName)
      .shifts.push(shift);
  }

  for (const entry of entries) {
    const shift = entry.shiftId ? shiftById.get(entry.shiftId) : undefined;
    const date = shift
      ? localParts(shift.start, timeZone).date
      : localParts(entry.clockedInAt, timeZone).date;
    const locationId = shift?.locationId ?? entry.locationId;
    const locationName = shift?.locationName ?? entry.locationName;
    group(date, entry.employeeId, entry.employeeName, locationId, locationName)
      .entries.push(entry);
  }

  return [...groups.values()]
    .map((g) => summariseGroup(g, now))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.employeeName.localeCompare(b.employeeName) ||
        a.employeeId.localeCompare(b.employeeId) ||
        a.locationName.localeCompare(b.locationName),
    );
}

/**
 * Totals per employee over whatever rows the period query produced. The totals
 * are the plain sum of the rows handed in — the period view and the day view
 * can never disagree about a day.
 */
export function summarise(rows: DayRow[]): PeriodRow[] {
  const byEmployee = new Map<string, PeriodRow>();

  for (const row of rows) {
    let total = byEmployee.get(row.employeeId);
    if (!total) {
      total = {
        employeeId: row.employeeId,
        employeeName: row.employeeName,
        scheduledMinutes: 0,
        actualMinutes: 0,
        varianceMinutes: 0,
        days: [],
      };
      byEmployee.set(row.employeeId, total);
    }
    total.scheduledMinutes += row.scheduledMinutes;
    total.actualMinutes += row.actualMinutes;
    total.varianceMinutes += row.varianceMinutes;
    total.days.push(row);
  }

  return [...byEmployee.values()].sort(
    (a, b) => a.employeeName.localeCompare(b.employeeName) || a.employeeId.localeCompare(b.employeeId),
  );
}
