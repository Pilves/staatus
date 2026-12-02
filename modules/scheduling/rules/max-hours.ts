import { type Interval, hoursWithin, overlaps, subtract } from './interval';
import { localDates } from './zoned';

/**
 * §3.3 "Working hours" / §3.4 filter 6: hours are capped over the location's
 * full accounting window, summed across every `schedule_period` in it — not
 * only the current draft. Checking one period lets an employee exceed the cap
 * across two consecutive periods (AGENTS.md "Scheduling invariants").
 *
 * `maxWeeklyHours` is a hard limit (§3.3 "Individual hours"); null means the
 * employee has no individual cap and only the other filters apply.
 */
export function withinMaxHours(
  candidate: Interval,
  existing: Interval[],
  accountingWindow: Interval,
  maxWeeklyHours: number | null,
  accountingPeriodWeeks: number,
): boolean {
  if (maxWeeklyHours === null) return true;
  const total =
    existing.reduce((sum, i) => sum + hoursWithin(i, accountingWindow), 0) +
    hoursWithin(candidate, accountingWindow);
  return total <= maxWeeklyHours * accountingPeriodWeeks;
}


/** An approved cap for a complete calendar month in the business's zone. */
export type HoursAllowance = Interval & { maxHours: number };

/**
 * Approvals replace only the individual's hours cap inside their own month.
 * Count the whole approved month even when the draft covers only a week.
 * Unapproved portions retain the normal cap, prorated by local calendar days.
 * Other rule functions never read this allowance.
 */
export function withinHoursLimit(
  candidate: Interval, existing: Interval[], accountingWindow: Interval,
  maxWeeklyHours: number | null, accountingPeriodWeeks: number,
  allowances: HoursAllowance[] = [], timeZone: string,
): boolean {
  const active = allowances.filter((a) => overlaps(a, accountingWindow) || overlaps(a, candidate));
  if (active.length === 0) return withinMaxHours(candidate, existing, accountingWindow, maxWeeklyHours, accountingPeriodWeeks);
  const intervals = [...existing, candidate];
  for (const allowance of active) {
    if (intervals.reduce((sum, i) => sum + hoursWithin(i, allowance), 0) > allowance.maxHours + 1e-8) return false;
  }
  if (maxWeeklyHours === null) return true;
  const remaining = subtract([accountingWindow], active);
  const days = remaining.reduce((sum, i) => sum + localDates(i.start, i.end, timeZone).length, 0);
  const totalDays = localDates(accountingWindow.start, accountingWindow.end, timeZone).length;
  const cap = maxWeeklyHours * accountingPeriodWeeks * days / totalDays;
  const total = intervals.reduce((sum, i) => sum + remaining.reduce((hours, window) => hours + hoursWithin(i, window), 0), 0);
  return total <= cap + 1e-8;
}
