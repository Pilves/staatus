import { type Interval, HOUR_MS, intersect, merge } from './interval';
import type { JurisdictionRules } from './jurisdiction';

const WEEK_MS = 7 * 24 * HOUR_MS;

/**
 * The single longest continuous rest gap inside `window`, given whatever of
 * `intervals` falls in it. Shared by `hasWeeklyRest` (does the longest gap
 * clear one threshold) and `periodAverageWeeklyRestHours` (average the longest
 * gap of each week) — one busy-merge-and-scan, two ways of reading it.
 */
function longestRestGapHours(intervals: Interval[], window: Interval): number {
  const busy = merge(
    intervals.map((i) => intersect(i, window)).filter((i): i is Interval => i !== null),
  );
  let cursor = window.start.getTime();
  let longestMs = 0;
  for (const b of busy) {
    longestMs = Math.max(longestMs, b.start.getTime() - cursor);
    cursor = Math.max(cursor, b.end.getTime());
  }
  longestMs = Math.max(longestMs, window.end.getTime() - cursor);
  return longestMs / HOUR_MS;
}

/**
 * §3.3 "Weekly rest" / §3.4 filter 5: one continuous rest of at least
 * `minRestHours` inside the rolling 7-day window `[candidate.end − 7 days, candidate.end)`.
 * The candidate is included in the busy set — a long shift cannot silently consume
 * the last available rest gap. Rolling, not calendar — a Sunday-to-Saturday check
 * would let an employee work fourteen days straight across a week boundary.
 *
 * `minRestHours` is the caller's call, not this function's: pass
 * `weeklyRestMinimum` in place of `rules.minWeeklyRestHours` wherever the
 * 36 h summed-working-time exception should be allowed to apply.
 */
export function hasWeeklyRest(
  candidate: Interval,
  existing: Interval[],
  minRestHours: number,
): boolean {
  const window: Interval = {
    start: new Date(candidate.end.getTime() - WEEK_MS),
    end: candidate.end,
  };
  return longestRestGapHours([candidate, ...existing], window) >= minRestHours;
}

/**
 * TLS §52(2) summed-working-time exception: the average, across every 7-day
 * slice of the accounting window (consecutive from its start), of that week's
 * longest continuous rest gap. The exception is only legal when this average
 * still reaches the jurisdiction's standard weekly rest (48 h) — a single
 * reduced week must be made up elsewhere in the same accounting period.
 *
 * Calendar months can include a partial final week; never count rest outside
 * the accounting window. `accountingPeriodWeeks` includes that fraction.
 */
export function periodAverageWeeklyRestHours(
  intervals: Interval[],
  accountingWindow: Interval,
  accountingPeriodWeeks: number,
): number {
  let total = 0;
  for (let week = 0; week < accountingPeriodWeeks; week++) {
    const slice: Interval = {
      start: new Date(accountingWindow.start.getTime() + week * WEEK_MS),
      end: new Date(Math.min(accountingWindow.end.getTime(), accountingWindow.start.getTime() + (week + 1) * WEEK_MS)),
    };
    total += longestRestGapHours(intervals, slice);
  }
  return total / accountingPeriodWeeks;
}

/**
 * The weekly-rest minimum to check `candidate` against: the jurisdiction's
 * reduced summed-working-time figure when this employee's contract has it
 * (`employee.summedWorkingTime`) and the accounting-period average rest —
 * computed over the candidate plus whatever of `existing` is known so far —
 * still reaches the standard minimum; the standard minimum otherwise.
 *
 * "So far" is the same incompleteness `runGenerator`'s own `assignedHours`
 * lives with: mid-pass, later shifts this employee will still be given are not
 * yet in `existing`, so the true full-period average is not knowable until the
 * pass finishes. Every shift not yet assigned only adds busy time, never rest,
 * so the average computed here is a ceiling — it can only fall, never rise, as
 * generation continues. That makes an *ineligible* verdict trustworthy (things
 * can only get worse), but an *eligible* one is provisional: this candidate's
 * own exception is granted on the strength of an average later shifts in the
 * same run may still erode below 48 h, and that grant is not revisited once
 * made — only the employee's *next* affected shift sees the lower figure and
 * is judged by it. Known limitation, not fixed here (see the project documentation); closing
 * it needs either a second validation pass over the finished `GeneratorResult`
 * or reserving each week's rest budget before the greedy pass starts.
 * (draft.ts and swaps.ts, an edit or an approved swap, both re-derive warnings
 * from the snapshot at that moment, so the same rule and the same limitation
 * apply there too.)
 */
export function weeklyRestMinimum(
  rules: JurisdictionRules,
  employee: { summedWorkingTime: boolean },
  candidate: Interval,
  existing: Interval[],
  accountingWindow: Interval,
  accountingPeriodWeeks: number,
): number {
  if (!employee.summedWorkingTime || rules.summedWorkingTimeWeeklyRestHours === null) {
    return rules.minWeeklyRestHours;
  }
  const average = periodAverageWeeklyRestHours(
    [candidate, ...existing],
    accountingWindow,
    accountingPeriodWeeks,
  );
  return average >= rules.minWeeklyRestHours
    ? rules.summedWorkingTimeWeeklyRestHours
    : rules.minWeeklyRestHours;
}
