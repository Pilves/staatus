import type { PeriodRow } from './types';
import { accountingDates } from '@/lib/people/accounting-period';
import { addDays } from '@/lib/dates';

// The window the attendance totals are summed over, and what in it has
// happened yet. Pure, so both answers are pinned in a unit
// test rather than read off a rendered page.

/**
 * Inclusive of both ends: `from = to` is one day, and 92 days covers a
 * quarter. Here rather than in `report.ts`, which enforces it, so this module
 * stays free of the database client.
 */
export const MAX_PERIOD_DAYS = 92;

const MINUTE_MS = 60_000;

/**
 * The location's accounting period around `date`, the same window the
 * generator's hours filter judges (the project documentation §3.4):
 * `accountingPeriodWeeks` ending at the end date of the schedule period that
 * contains `date`, or at `date` itself when no period does. Superseded versions
 * are not periods any more; a published one wins over a draft of the same
 * dates.
 *
 * Several locations in view read the union of their windows, as Today's hours
 * summary does, capped to what one report may cover by keeping its end.
 */
export function accountingWindow(
  date: string,
  locations: { id: string; accountingPeriodWeeks: number | null }[],
  periods: { locationId: string; startDate: string; endDate: string; status: string }[],
): { from: string; to: string } {
  const windows = locations.map((location) => {
    const current = periods
      .filter((p) => p.locationId === location.id && p.status !== 'superseded'
        && p.startDate <= date && date <= p.endDate)
      .sort((a, b) => Number(b.status === 'published') - Number(a.status === 'published'))[0];
    const to = current?.endDate ?? date;
    return { from: accountingDates(to, location.accountingPeriodWeeks).from, to };
  });
  if (windows.length === 0) return { from: accountingDates(date, null).from, to: date };
  const to = windows.map((w) => w.to).sort().at(-1)!;
  const from = windows.map((w) => w.from).sort()[0];
  return { from: from < addDays(to, 1 - MAX_PERIOD_DAYS) ? addDays(to, 1 - MAX_PERIOD_DAYS) : from, to };
}

/**
 * Totals as of `now`: rostered time counts only as far as it has happened, so
 * a shift later today, or next week in the same period, is not already owed
 * ("0 min / 8 h" at 01:40 for a 07:00 start). Worked time is already only what
 * was clocked. People with nothing yet on either side drop out.
 */
export function workedSoFar(employees: PeriodRow[], now: Date): PeriodRow[] {
  return employees.flatMap((row) => {
    const ms = row.days.flatMap((day) => day.shifts).reduce((sum, shift) =>
      sum + Math.max(0, Math.min(shift.end.getTime(), now.getTime()) - shift.start.getTime()), 0);
    const scheduledMinutes = Math.round(ms / MINUTE_MS);
    if (scheduledMinutes === 0 && row.actualMinutes === 0) return [];
    return [{ ...row, scheduledMinutes, varianceMinutes: row.actualMinutes - scheduledMinutes }];
  });
}
