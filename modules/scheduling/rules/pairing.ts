import type { Interval } from './interval';
import { overlaps } from './interval';

export type PairRule = { employeeId: string; otherEmployeeId: string; kind: 'avoid' | 'mentor' };
export type LocatedWork = Interval & { employeeId: string; locationId?: string };

/** Fraction covered by selected colleagues, merging overlap without double counting. */
function coverage(employeeId: string, locationId: string, shift: Interval, rules: PairRule[], work: LocatedWork[]): number {
  const mentors = new Set(rules.filter((r) => r.kind === 'mentor' && r.employeeId === employeeId).map((r) => r.otherEmployeeId));
  const intervals = work.filter((w) => w.locationId === locationId && mentors.has(w.employeeId) && overlaps(w, shift))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  let end = shift.start.getTime();
  let covered = 0;
  for (const interval of intervals) {
    const start = Math.max(end, interval.start.getTime());
    const until = Math.min(shift.end.getTime(), interval.end.getTime());
    covered += Math.max(0, until - start);
    end = Math.max(end, until);
  }
  return covered / (shift.end.getTime() - shift.start.getTime());
}

/** Prefer support in either assignment order, without making it a hard rule. */
export function trainingPreference(employeeId: string, locationId: string, shift: Interval, rules: PairRule[], work: LocatedWork[]): number {
  let score = rules.some((r) => r.kind === 'mentor' && r.employeeId === employeeId)
    ? coverage(employeeId, locationId, shift, rules, work) - 1 : 0;
  const learners = new Set(rules.filter((r) => r.kind === 'mentor' && r.otherEmployeeId === employeeId).map((r) => r.employeeId));
  const withCandidate = [...work, { ...shift, employeeId, locationId }];
  for (const learnerShift of work) {
    if (learnerShift.locationId === locationId && learners.has(learnerShift.employeeId) && overlaps(shift, learnerShift)) {
      score += coverage(learnerShift.employeeId, locationId, learnerShift, rules, withCandidate)
        - coverage(learnerShift.employeeId, locationId, learnerShift, rules, work);
    }
  }
  return score;
}

export function pairingPenalty(employeeId: string, locationId: string, shift: Interval, rules: PairRule[], work: LocatedWork[]): number {
  const avoid = new Set(rules.filter((r) => r.kind === 'avoid' && (r.employeeId === employeeId || r.otherEmployeeId === employeeId))
    .map((r) => r.employeeId === employeeId ? r.otherEmployeeId : r.employeeId));
  return new Set(work.filter((w) => w.locationId === locationId && avoid.has(w.employeeId) && overlaps(w, shift)).map((w) => w.employeeId)).size;
}
