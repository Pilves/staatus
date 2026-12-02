import { type Interval, HOUR_MS, overlaps } from './interval';

/**
 * §3.3 "Daily rest" / §3.4 filter 4: at least `minRestHours` of continuous rest
 * between the end of one shift and the start of the next, counted across all
 * locations for the same employee. `existing` must therefore be every interval
 * already worked by this employee, not only the current location's.
 *
 * Exactly `minRestHours` of rest passes; the requirement is a minimum.
 */
export function hasDailyRest(
  candidate: Interval,
  existing: Interval[],
  minRestHours: number,
): boolean {
  const min = minRestHours * HOUR_MS;
  for (const other of existing) {
    if (overlaps(candidate, other)) return false;
    const gap =
      other.end.getTime() <= candidate.start.getTime()
        ? candidate.start.getTime() - other.end.getTime()
        : other.start.getTime() - candidate.end.getTime();
    if (gap < min) return false;
  }
  return true;
}
