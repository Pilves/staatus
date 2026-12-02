import { type Interval, HOUR_MS, hoursWithin } from './interval';
import type { NightWorkRules } from './jurisdiction';
import { fromLocal, localDates } from './zoned';

const WEEK_MS = 7 * 24 * HOUR_MS;

/**
 * Töölepingu seadus § 50: an employee who works at least three hours of their
 * daily working time at night (22:00–06:00, § 45) is a night worker, and a
 * night worker may not work more than eight hours per 24 on average over a
 * seven-day calculation period — 48 hours in any seven days. The Act's other
 * door into night-worker status, a third of the annual working time at night,
 * needs a year of records no schedule holds and is not judged here; the
 * § 50(2) eight-hours-in-any-24 cap for hazardous work needs a flag no
 * employee record carries. Both are said in the report as not checked.
 *
 * § 50(3) takes the 24-hour weekly rest out of the seven-day period, so the
 * average is over six days and the cap is 6 × 8 = 48 hours, whether or not
 * the rest was actually taken (that is the weekly-rest rule's business).
 * Rolling, like the weekly-rest window, so a week boundary cannot hide a run.
 */

/** The days of the seven the average runs over, once the weekly rest is excluded (§ 50(3)). */
const AVERAGED_DAYS = 6;

/** Hours of `interval` between the night's start and end, local time, at their real length across a clock change. */
export function nightHours(interval: Interval, rules: NightWorkRules, timeZone: string): number {
  let total = 0;
  for (const date of localDates(new Date(interval.start.getTime() - 24 * HOUR_MS), interval.end, timeZone)) {
    const night = { start: fromLocal(date, rules.nightStartHour * 60, timeZone), end: fromLocal(date, (24 + rules.nightEndHour) * 60, timeZone) };
    total += hoursWithin(interval, night);
  }
  return total;
}

/** Whether this shift makes the person a night worker on that day (§ 50(1), the daily door). */
export const isNightWorkerShift = (interval: Interval, rules: NightWorkRules, timeZone: string): boolean =>
  nightHours(interval, rules, timeZone) >= rules.nightWorkerDailyNightHours;

export type NightWorkCheck =
  | { ok: true }
  | { ok: false; hours: number; capHours: number; nightHours: number; windowFrom: Date; windowTo: Date };

/**
 * § 50(1) for one shift: when it is a night worker's shift, everything the
 * person works in the seven days ending with it, the shift included, must stay
 * within the average — `averageDailyHours × 6`, the weekly rest excluded. A shift with too little night
 * in it is not held to the cap by this rule, whatever else the week holds.
 */
export function nightWorkCheck(candidate: Interval, existing: Interval[], rules: NightWorkRules, timeZone: string): NightWorkCheck {
  const night = nightHours(candidate, rules, timeZone);
  if (night < rules.nightWorkerDailyNightHours) return { ok: true };
  const window = { start: new Date(candidate.end.getTime() - WEEK_MS), end: candidate.end };
  const worked = [candidate, ...existing].reduce((sum, i) => sum + hoursWithin(i, window), 0);
  const capHours = rules.averageDailyHours * AVERAGED_DAYS;
  if (worked <= capHours) return { ok: true };
  return { ok: false, hours: worked, capHours, nightHours: night, windowFrom: window.start, windowTo: window.end };
}
