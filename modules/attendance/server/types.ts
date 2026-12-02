/**
 * The shapes the attendance reports are built from and rendered from (T&A
 * design §2 "Reports"). Pure data: nothing here — and nothing in
 * `variance.ts` — touches a database, so the report ops, the CSV export and
 * the manager views all agree on one vocabulary that can be pinned in a unit
 * test.
 *
 * Instants are `Date`, like every other pure module in the repo
 * (`modules/scheduling/server/diff.ts`, `rules/interval.ts`). Serialising them to ISO
 * strings is the HTTP boundary's job, not this module's.
 */

/** `attendance.entry_status`. A voided entry keeps its row and its audit. */
export type EntryStatus = 'open' | 'closed' | 'voided';

/**
 * What the day view labels an employee-day as. One label per row, decided by
 * `statusFor` in `variance.ts`; `late` and `early_leave` are the only two that
 * can both be true of a day, and `late` wins.
 */
export type AttendanceStatus =
  | 'present'
  | 'late'
  | 'early_leave'
  | 'absent'
  | 'upcoming'
  | 'unscheduled'
  | 'in_progress';

/**
 * One published shift, as the report compares actuals against it. Mirrors
 * `ScheduledShift` from the scheduling read interface, minus what a report
 * does not render (`roleName`) and plus the employee's name, so the day view
 * and the CSV need no second query. The caller decides which shifts are
 * scheduled at all: a superseded or draft shift simply is not in the list, and
 * entries pointing at it read as unscheduled.
 */
export type AttendanceShift = {
  shiftId: string;
  employeeId: string;
  employeeName: string;
  locationId: string;
  locationName: string;
  start: Date;
  end: Date;
};

/**
 * One `attendance.time_entry` row, with the names its row has to print.
 *
 * `shiftId` is the snapshot taken at clock-in and the only thing pairing
 * matches on; null means the employee clocked in unscheduled. Several entries
 * may carry the same `shiftId` — a break is a clock-out followed by a
 * clock-in, and they sum (accepted decision 4).
 */
export type TimeEntry = {
  id: string;
  employeeId: string;
  employeeName: string;
  locationId: string;
  locationName: string;
  shiftId: string | null;
  status: EntryStatus;
  clockedInAt: Date;
  /** Null while the entry is open; the row then counts up to "now". */
  clockedOutAt: Date | null;
  /** True when the entry carries at least one `time_entry_correction` row. */
  corrected: boolean;
  /** At least one edit was made by this employee. */
  employeeEdited?: boolean;
  /** The employee added this entry themselves (ADR 0054 amendment). */
  employeeAdded?: boolean;
};

/**
 * One employee, one calendar date in the tenant time zone, one location — the
 * unit the day view lists and the CSV prints a line for. Location is part of
 * the identity because the row prints one location and an accounting period is
 * per location; an employee who worked two locations on one date has two rows.
 *
 * Minutes are whole numbers and raw: no rounding to payroll increments and no
 * grace subtracted (accepted decision 5). The 5-minute grace only ever moves
 * `status`.
 */
export type DayRow = {
  /** `YYYY-MM-DD` in the tenant time zone. */
  date: string;
  employeeId: string;
  employeeName: string;
  locationId: string;
  locationName: string;
  /** Scheduled shifts for this employee-day-location, earliest start first. */
  shifts: AttendanceShift[];
  /** Every entry, voided ones included, earliest clock-in first. */
  entries: TimeEntry[];
  scheduledMinutes: number;
  /** Closed entries in full, an open entry up to the injected "now". Voided entries excluded. */
  actualMinutes: number;
  /** `actualMinutes - scheduledMinutes`; negative means short. */
  varianceMinutes: number;
  status: AttendanceStatus;
  /** True when any entry on the row was created, edited, voided or auto-closed. */
  corrected: boolean;
};

/** One employee's totals over a period, with the days they were summed from. */
export type PeriodRow = {
  employeeId: string;
  employeeName: string;
  scheduledMinutes: number;
  actualMinutes: number;
  varianceMinutes: number;
  /** The rows this total was summed from, in the order `pairEntries` returned them. */
  days: DayRow[];
};
