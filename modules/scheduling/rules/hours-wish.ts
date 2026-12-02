/**
 * The hours-fairness term of §3.4 step 7, measured against each person's own
 * weekly wish (ADR 0019). Pure, like `preference.ts` beside it, so the
 * generator core can import it without pulling in a database.
 *
 * Fairness is "furthest below what you asked for goes first": hours already
 * assigned in the accounting window divided by the weekly target. The
 * accounting weeks are common to everyone, so they drop out of the order.
 */
export type HoursWish = {
  desiredWeeklyHours: number | null;
  minWeeklyHours: number | null;
  maxWeeklyHours: number | null;
};

/**
 * The employee's own wish, held inside the owner's limits. The write refuses
 * a wish outside them, but the owner may move a limit later; the limit wins.
 */
function ownTarget(e: HoursWish): number | null {
  if (e.desiredWeeklyHours === null) return null;
  let target = e.desiredWeeklyHours;
  if (e.maxWeeklyHours !== null) target = Math.min(target, e.maxWeeklyHours);
  if (e.minWeeklyHours !== null) target = Math.max(target, e.minWeeklyHours);
  return target;
}

/**
 * What somebody who stated no wish is measured against: the median of every
 * colleague's wish, or their weekly cap where they have no wish. One number
 * for every non-wisher, so a tenant where nobody has a wish sorts exactly by
 * hours, as before. With no figure anywhere it does not matter which number
 * this is; 1 keeps the arithmetic finite.
 */
export function fallbackTarget(employees: HoursWish[]): number {
  const known = employees
    .map((e) => ownTarget(e) ?? e.maxWeeklyHours)
    .filter((h): h is number => h !== null && h > 0)
    .sort((a, b) => a - b);
  if (known.length === 0) return 1;
  const mid = known.length >> 1;
  return known.length % 2 === 1 ? known[mid] : (known[mid - 1] + known[mid]) / 2;
}

export function hoursTarget(e: HoursWish, fallback: number): number {
  return ownTarget(e) ?? fallback;
}

/**
 * Ascending by hours ÷ target, compared by cross-multiplying so there is no
 * division and equal ratios tie exactly — the tie then falls to the
 * preference, soft-availability and id terms. With equal targets this is the
 * sign of `a.hours - b.hours`, the sort the product had before ADR 0019.
 */
export function compareHoursToWish(
  a: { hours: number; target: number },
  b: { hours: number; target: number },
): number {
  return a.hours * b.target - b.hours * a.target;
}
