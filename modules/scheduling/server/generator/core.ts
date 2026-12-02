import { trainingPreference, pairingPenalty } from '../../rules/pairing';
import { isHardAvailable, softAvailabilityScore } from '../../rules/availability';
import { hasDailyRest } from '../../rules/daily-rest';
import { hasLeftBy, isEligible } from '../../rules/eligibility';
import { hoursWithin, type Interval } from '../../rules/interval';
import { withinHoursLimit } from '../../rules/max-hours';
import { isMinorAt, minorRulesAllow } from '../../rules/minor';
import { nightWorkCheck } from '../../rules/night-work';
import { hasWeeklyRest, weeklyRestMinimum } from '../../rules/weekly-rest';
import { localParts } from '../../rules/zoned';
import { indexHistory, preferenceScore } from '../../rules/preference';
import { compareHoursToWish, fallbackTarget, hoursTarget } from '../../rules/hours-wish';
import type { GeneratorResult, Snapshot, UnfilledReasons } from './types';

const emptyReasons = (): UnfilledReasons => ({
  eligibility: 0,
  availability: 0,
  minor: 0,
  dailyRest: 0,
  weeklyRest: 0,
  nightWork: 0,
  maxHours: 0,
});

/**
 * Constraint-checking greedy assignment
 * (the project documentation §3.4). Pure: it decides from the snapshot
 * and returns decisions, so every filter is testable without a database and the
 * write step has nothing to reason about.
 *
 * Filters run in the documented order and each failure is counted once, against
 * the first filter that rejected the employee — that is what the review step
 * shows the manager for an unfilled shift.
 */
export function runGenerator(snapshot: Snapshot): GeneratorResult {
  const { rules, timeZone, accountingWindow, accountingPeriodWeeks } = snapshot;

  const pairRules = snapshot.pairRules ?? [];
  const activeEmployees = new Set(snapshot.employees.map((e) => e.id));
  const locatedWork = snapshot.worked.filter((w) => activeEmployees.has(w.employeeId));
  const workedBy = new Map<string, Interval[]>();
  const addWorked = (employeeId: string, interval: Interval) => {
    const list = workedBy.get(employeeId);
    if (list) list.push(interval);
    else workedBy.set(employeeId, [interval]);
  };
  for (const w of snapshot.worked) addWorked(w.employeeId, { start: w.start, end: w.end, breakMinutes: w.breakMinutes });

  // §3.4 step 7 balances hours across the accounting period, so the seed counts
  // only the part of each existing interval that falls inside it. `worked` is
  // read over a window widened by seven days at each end for the rest checks;
  // seeding from that wider span would let a shift just outside the accounting
  // period push an employee down the fairness order for no reason.
  const assignedHours = new Map<string, number>();
  for (const [employeeId, intervals] of workedBy) {
    assignedHours.set(
      employeeId,
      intervals.reduce((sum, i) => sum + hoursWithin(i, accountingWindow), 0),
    );
  }

  // Deterministic: start, end, location, role, then id. Ids come last because
  // "Regenerate everything" rebuilds every shift under a fresh random id; with
  // the id deciding between two shifts that start together, the same targets
  // could give a different rota on every run. Shifts equal up to the id are
  // interchangeable, so which of them comes first cannot change the rota.
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const shifts = [...snapshot.shifts].sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      a.end.getTime() - b.end.getTime() ||
      cmp(a.locationId, b.locationId) ||
      cmp(a.roleId, b.roleId) ||
      cmp(a.id, b.id),
  );
  const employees = [...snapshot.employees].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );

  // Built once: the candidate loop asks it per employee per shift.
  const history = indexHistory(snapshot.history);
  // One figure for everyone without a wish, from the whole roster (ADR 0019).
  const fallback = fallbackTarget(snapshot.employees);

  const assignments: GeneratorResult['assignments'] = [];
  const unfilled: GeneratorResult['unfilled'] = [];

  for (const shift of shifts) {
    // Manual overrides are never touched. Their hours were already counted via
    // `worked`, so they still constrain everyone's rest and totals (§3.2). One
    // a manager created and never filled still has nobody on it, so it is
    // reported as unfilled rather than dropped from both lists — review must
    // never hide a shift that lacks an employee (§3.1 step 3).
    if (shift.isManualOverride) {
      if (shift.assignedEmployeeId === null) {
        unfilled.push({ shiftId: shift.id, isManualOverride: true, reasons: emptyReasons() });
      }
      continue;
    }

    const candidateShift: Interval = { start: shift.start, end: shift.end, breakMinutes: shift.breakMinutes };
    const reasons = emptyReasons();
    const passing: {
      employeeId: string;
      hours: number;
      target: number;
      preference: number;
      pairing: number;
      training: number;
      soft: number;
    }[] = [];
    // The pattern a `stable` or `varied` employee is measured against. Local
    // weekday and start time, in the tenant's zone, so the rhythm survives a
    // DST change the way the employee experiences it.
    const local = localParts(shift.start, timeZone);
    const pattern = {
      weekday: local.weekday,
      startMinutes: local.minutes,
      locationId: shift.locationId,
      roleId: shift.roleId,
    };

    for (const employee of employees) {
      if (!isEligible(employee, shift) || hasLeftBy(employee, shift.start)) {
        reasons.eligibility += 1;
        continue;
      }
      const worked = workedBy.get(employee.id) ?? [];
      if (!isHardAvailable(candidateShift, employee.templates, employee.exceptions, timeZone)) {
        reasons.availability += 1;
        continue;
      }
      if (
        isMinorAt(employee.isMinor, employee.dateOfBirth, shift.start) &&
        !minorRulesAllow(candidateShift, worked, employee, rules, timeZone)
      ) {
        reasons.minor += 1;
        continue;
      }
      // Subsumed for minors: filter 3 already applied their bracket's longer
      // rest, and reports a rest rejection as `minor` rather than `dailyRest`.
      if (!hasDailyRest(candidateShift, worked, rules.minDailyRestHours)) {
        reasons.dailyRest += 1;
        continue;
      }
      const minWeeklyRest = weeklyRestMinimum(
        rules,
        employee,
        candidateShift,
        worked,
        accountingWindow,
        accountingPeriodWeeks,
      );
      if (!hasWeeklyRest(candidateShift, worked, minWeeklyRest)) {
        reasons.weeklyRest += 1;
        continue;
      }
      // 5a: a night worker's 48 hours in the seven days ending with this shift (TLS § 50).
      if (!nightWorkCheck(candidateShift, worked, rules.nightWork, timeZone).ok) {
        reasons.nightWork += 1;
        continue;
      }
      if (
        !withinHoursLimit(
          candidateShift,
          worked,
          accountingWindow,
          employee.maxWeeklyHours,
          accountingPeriodWeeks,
          employee.hoursAllowances, timeZone,
        )
      ) {
        reasons.maxHours += 1;
        continue;
      }
      passing.push({
        training: trainingPreference(employee.id, shift.locationId, candidateShift, pairRules, locatedWork),
        pairing: pairingPenalty(employee.id, shift.locationId, candidateShift, pairRules, locatedWork),
        employeeId: employee.id,
        hours: assignedHours.get(employee.id) ?? 0,
        target: hoursTarget(employee, fallback),
        preference: preferenceScore(
          employee.schedulingPreference,
          employee.id,
          pattern,
          history,
        ),
        soft: softAvailabilityScore(
          candidateShift,
          employee.templates,
          employee.exceptions,
          timeZone,
        ),
      });
    }

    if (passing.length === 0) {
      // Never silently omitted (§3.1 step 3).
      unfilled.push({ shiftId: shift.id, isManualOverride: false, reasons });
      continue;
    }

    // §3.4 step 7: furthest below their weekly wish first (hours so far ÷
    // wish, ADR 0019 — with no wishes anywhere, fewest hours first), then the
    // experienced support and fewer avoided pairings, then the employee's shaping preference, then soft-availability
    // score, then id. The preference sits below hours on purpose — fair
    // hours is the promise the product makes to everyone, and one person's
    // taste must not cost another person theirs. It sits above the soft-availability score because that
    // score is a property of the shift's hours, while this is the employee's
    // stated answer to the question the sort is actually asking. `balanced`
    // scores zero for every candidate, so a tenant where nobody has changed
    // the default sorts exactly as it did before.
    passing.sort(
      (a, b) =>
        compareHoursToWish(a, b) ||
        b.training - a.training ||
        a.pairing - b.pairing ||
        b.preference - a.preference ||
        b.soft - a.soft ||
        (a.employeeId < b.employeeId ? -1 : a.employeeId > b.employeeId ? 1 : 0),
    );
    const chosen = passing[0];
    assignments.push({ shiftId: shift.id, employeeId: chosen.employeeId });
    addWorked(chosen.employeeId, candidateShift);
    locatedWork.push({ ...candidateShift, employeeId: chosen.employeeId, shiftId: shift.id, locationId: shift.locationId });
    assignedHours.set(chosen.employeeId, chosen.hours + hoursWithin(candidateShift, accountingWindow));
  }

  return { assignments, unfilled };
}

