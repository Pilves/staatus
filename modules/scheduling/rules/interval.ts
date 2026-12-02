/**
 * Half-open time interval `[start, end)`. Every rule works on these.
 *
 * A shift's interval may carry its planned unpaid break (ADR 0059).
 * The break is not working time, so the hours below leave it out; the rest and
 * overlap rules read only `start` and `end`, since a break does not interrupt
 * a shift.
 */
export type Interval = { start: Date; end: Date; breakMinutes?: number };

export const HOUR_MS = 3_600_000;

/**
 * Where a planned break is counted: the middle of the shift. A shift says how
 * long its break is, not when, and the middle is the one place that favours
 * neither its start nor its end (night and holiday minutes, a window's edge).
 * Never longer than the shift. Null without a break.
 */
export function breakOf(i: Interval): Interval | null {
  const length = i.end.getTime() - i.start.getTime();
  const pause = Math.min(Math.max(i.breakMinutes ?? 0, 0) * 60_000, Math.max(length, 0));
  if (pause === 0) return null;
  const start = i.start.getTime() + (length - pause) / 2;
  return { start: new Date(start), end: new Date(start + pause) };
}

/** The worked parts of a shift: its interval less its break, one or two pieces. */
export function workedParts(i: Interval): Interval[] {
  const pause = breakOf(i);
  if (!pause) return [{ start: i.start, end: i.end }];
  return [{ start: i.start, end: pause.start }, { start: pause.end, end: i.end }]
    .filter((part) => part.start.getTime() < part.end.getTime());
}

/** Working hours: the interval's length less its planned break. */
export function hours(i: Interval): number {
  const pause = breakOf(i);
  return (i.end.getTime() - i.start.getTime() - (pause ? pause.end.getTime() - pause.start.getTime() : 0)) / HOUR_MS;
}

/** `hours` of a shift as pages carry it (ISO string or epoch ms), so a break never counts past its shift. */
export const shiftHours = (s: { startsAt: string | number; endsAt: string | number; breakMinutes?: number }): number =>
  hours({ start: new Date(s.startsAt), end: new Date(s.endsAt), breakMinutes: s.breakMinutes });

export const overlaps = (a: Interval, b: Interval): boolean =>
  a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();

/** Intersection, or null when the two do not overlap. */
export function intersect(a: Interval, b: Interval): Interval | null {
  const start = Math.max(a.start.getTime(), b.start.getTime());
  const end = Math.min(a.end.getTime(), b.end.getTime());
  return start < end ? { start: new Date(start), end: new Date(end) } : null;
}

/**
 * Hours of `i` that fall inside `window`, 0 when they do not overlap.
 *
 * Shared by the §3.4 hours filter and the step 7 fairness order on purpose: if
 * the two counted window hours differently, the order used to pick a candidate
 * would disagree with the filter that rejects them.
 */
export const hoursWithin = (i: Interval, window: Interval): number =>
  workedParts(i).reduce((sum, part) => {
    const clipped = intersect(part, window);
    return clipped ? sum + hours(clipped) : sum;
  }, 0);

/** Sorted, non-overlapping union. Touching intervals are merged. */
export function merge(intervals: Interval[]): Interval[] {
  const sorted = [...intervals]
    .filter((i) => i.start.getTime() < i.end.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start.getTime() <= last.end.getTime()) {
      if (i.end.getTime() > last.end.getTime()) last.end = i.end;
    } else {
      out.push({ start: i.start, end: i.end });
    }
  }
  return out;
}

/** True when `cover` leaves no gap inside `target`. */
export function covers(cover: Interval[], target: Interval): boolean {
  let at = target.start.getTime();
  for (const c of merge(cover)) {
    if (c.start.getTime() > at) return false;
    if (c.end.getTime() > at) at = c.end.getTime();
    if (at >= target.end.getTime()) return true;
  }
  return at >= target.end.getTime();
}

/** `minuend` minus every interval in `subtrahends`. */
export function subtract(minuend: Interval[], subtrahends: Interval[]): Interval[] {
  let out = merge(minuend);
  for (const s of merge(subtrahends)) {
    const next: Interval[] = [];
    for (const m of out) {
      if (!overlaps(m, s)) {
        next.push(m);
        continue;
      }
      if (m.start.getTime() < s.start.getTime()) next.push({ start: m.start, end: s.start });
      if (m.end.getTime() > s.end.getTime()) next.push({ start: s.end, end: m.end });
    }
    out = next;
  }
  return out;
}
