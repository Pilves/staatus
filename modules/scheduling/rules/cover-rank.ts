import { compareHoursToWish } from './hours-wish';
import type { PrecheckResult } from './precheck';

export type CoverRankInput = {
  id: string;
  name: string;
  /** The precheck's first broken rule, null when none (`firstBroken`). */
  reason: PrecheckResult | null;
  /** Working hours over the full accounting window once this shift is theirs. */
  hoursAfter: number;
  /** Their weekly hours wish within the owner's limits, or the tenant figure (ADR 0019). */
  hoursTarget: number;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The ranked suggestions for Ask to cover (ADR 0068). Deterministic
 * and explainable from what the list shows: people with no warning first;
 * then the lowest share of their hours wish once they have this shift, the
 * hours fairness of §3.4 step 7; then name and id. A warning is never hidden,
 * only ranked below everyone without one.
 */
export function rankCoverCandidates<T extends CoverRankInput>(candidates: readonly T[]): T[] {
  return [...candidates].sort((a, b) =>
    Number(a.reason !== null) - Number(b.reason !== null)
    || compareHoursToWish({ hours: a.hoursAfter, target: a.hoursTarget }, { hours: b.hoursAfter, target: b.hoursTarget })
    || cmp(a.name, b.name)
    || cmp(a.id, b.id));
}
