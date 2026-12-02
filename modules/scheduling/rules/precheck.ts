import type { EmployeeRow, Snapshot, WorkedInterval } from '../server/generator/types';
import { isHardAvailable } from './availability';
import { hasDailyRest } from './daily-rest';
import { isEligible } from './eligibility';
import { type Interval, overlaps } from './interval';
import { withinHoursLimit } from './max-hours';
import { isMinorAt, minorRulesAllow } from './minor';
import { nightWorkCheck } from './night-work';
import { hasWeeklyRest, weeklyRestMinimum } from './weekly-rest';

/**
 * A rule an assignment breaks, in the §3.4 filter order. The same strings as
 * `DraftWarning` in `draft.ts`, which is what the write answers with; the
 * precheck test holds the two lists equal on the same data. Listed as values
 * too, so a write can validate the rules a manager acknowledged.
 */
export const brokenRuleIds = [
  'eligibility',
  'availability',
  'minor',
  'daily_rest',
  'weekly_rest',
  'night_work',
  'max_hours',
] as const;
export type BrokenRule = (typeof brokenRuleIds)[number];

/** What the precheck names first: an overlap with one of the person's own shifts, or a rule. */
export type PrecheckResult = BrokenRule | 'overlap';

export type PrecheckTarget = { locationId: string; roleId: string; interval: Interval };

type Context = Pick<Snapshot, 'rules' | 'timeZone' | 'accountingWindow' | 'accountingPeriodWeeks'>;

/**
 * Every rule assigning `person` to `target` breaks, given the intervals they
 * already work. The seven checks the draft write runs before it writes
 * (`warningsFor` in `draft.ts`), in its order, from the same rule functions —
 * so a read-only caller can say before the write what the write will say after.
 */
export function brokenRules(
  person: EmployeeRow,
  target: PrecheckTarget,
  existing: Interval[],
  context: Context,
): BrokenRule[] {
  const { rules, timeZone } = context;
  const broken: BrokenRule[] = [];
  if (!isEligible(person, target)) broken.push('eligibility');
  if (!isHardAvailable(target.interval, person.templates, person.exceptions, timeZone)) {
    broken.push('availability');
  }
  if (
    isMinorAt(person.isMinor, person.dateOfBirth, target.interval.start) &&
    !minorRulesAllow(target.interval, existing, person, rules, timeZone)
  ) {
    broken.push('minor');
  }
  if (!hasDailyRest(target.interval, existing, rules.minDailyRestHours)) broken.push('daily_rest');
  const minWeeklyRest = weeklyRestMinimum(
    rules,
    person,
    target.interval,
    existing,
    context.accountingWindow,
    context.accountingPeriodWeeks,
  );
  if (!hasWeeklyRest(target.interval, existing, minWeeklyRest)) broken.push('weekly_rest');
  // A night worker's 48 h in seven days (§ 50); also generator filter 5a.
  if (!nightWorkCheck(target.interval, existing, rules.nightWork, timeZone).ok) broken.push('night_work');
  if (
    !withinHoursLimit(
      target.interval,
      existing,
      context.accountingWindow,
      person.maxWeeklyHours,
      context.accountingPeriodWeeks,
      person.hoursAllowances, timeZone,
    )
  ) {
    broken.push('max_hours');
  }
  return broken;
}

/**
 * The one reason to show beside a name. An overlap comes first and by its own
 * name: the rest rules also fail on it, but "would break daily rest" sends the
 * manager to the evening before when the person is simply busy at that hour.
 */
export function firstBroken(
  person: EmployeeRow,
  target: PrecheckTarget,
  existing: Interval[],
  context: Context,
): PrecheckResult | null {
  if (existing.some((other) => overlaps(target.interval, other))) return 'overlap';
  return brokenRules(person, target, existing, context)[0] ?? null;
}

/**
 * What `employeeId` already works around `shiftId`, the way the write reads
 * it: the snapshot's worked set (the current version of every other period in
 * the window, ADR 0050, plus this draft's overrides) plus every assignment of this draft, the shift itself left out because it is
 * the candidate. Keyed by shift so an override present in both counts once.
 */
export function existingFor(
  worked: WorkedInterval[],
  draftAssignments: WorkedInterval[],
  employeeId: string,
  shiftId: string,
): Interval[] {
  const byShift = new Map<string, Interval>();
  for (const w of [...worked, ...draftAssignments]) {
    if (w.employeeId === employeeId && w.shiftId !== shiftId) {
      byShift.set(w.shiftId, { start: w.start, end: w.end, breakMinutes: w.breakMinutes });
    }
  }
  return [...byShift.values()];
}
