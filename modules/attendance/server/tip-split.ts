import { addDays, DAY_MS } from '../../../lib/dates';
import { fromLocal } from '../../scheduling/rules/zoned';

// The tip pool arithmetic (attendance spec §3b.7). Pure: strings, instants and
// integers in, integer cents out, so every rounding rule is pinned in
// `tests/attendance-tip-split.test.ts` without a database. Money never touches
// a float: amounts are integer cents and the kitchen share is basis points.
// No server-only import, so the form can parse the percent the way the server does.

export type TipGroup = 'kitchen' | 'staff';

/** The longest pool, both ends included: two months of a cafe's days. */
export const MAX_TIP_PERIOD_DAYS = 62;
export const MAX_TIP_TOTAL_CENTS = 10_000_000;
export const DEFAULT_KITCHEN_BASIS_POINTS = 2000;

const MINUTE_MS = 60_000;

/**
 * A decimal typed by a person, comma or dot, at most two decimals, scaled to
 * hundredths: "12,5" → 1250. Null for anything else — no sign, no exponent,
 * no thousands separator, no second separator — so "1.234,5" is refused rather
 * than guessed at.
 */
function hundredths(text: string, maxWhole: number): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  if (whole > maxWhole) return null;
  return whole * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** "250,00" → 25000 cents; 0.01 to 100 000.00 EUR, or null. */
export function parseTotalCents(text: string): number | null {
  const cents = hundredths(text, MAX_TIP_TOTAL_CENTS / 100);
  return cents === null || cents < 1 || cents > MAX_TIP_TOTAL_CENTS ? null : cents;
}

/** "20" → 2000, "12,5" → 1250; 0 to 100 %, or null. */
export function parseKitchenBasisPoints(text: string): number | null {
  const points = hundredths(text, 100);
  return points === null || points > 10_000 ? null : points;
}

/** Calendar days covered by `[from, to]`, both ends included. */
export function spanDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

/** Why a range of dates cannot be a pool, or null when it can. `YYYY-MM-DD` sorts as it dates. */
export function rangeProblem(from: string, to: string, today: string): 'range_reversed' | 'range_future' | 'range_too_long' | null {
  if (from > to) return 'range_reversed';
  if (to > today) return 'range_future';
  if (spanDays(from, to) > MAX_TIP_PERIOD_DAYS) return 'range_too_long';
  return null;
}

/** `[local start of from, local start of the day after to)` in the business zone; a DST day is 23 or 25 hours. */
export function tipWindow(from: string, to: string, timeZone: string): { start: Date; end: Date } {
  return { start: fromLocal(from, 0, timeZone), end: fromLocal(addDays(to, 1), 0, timeZone) };
}

/**
 * Whole minutes per employee inside the window: every interval clipped to it,
 * then each person's intervals merged into their union, so two overlapping
 * entries never count the same minute twice. Rounded once per person, from the
 * summed milliseconds, as payroll's `hoursFor` does. People with no minute
 * left are not in the map.
 */
export function workedMinutes(
  intervals: { employeeId: string; start: Date; end: Date }[],
  window: { start: Date; end: Date },
): Map<string, number> {
  const byEmployee = new Map<string, [number, number][]>();
  for (const interval of intervals) {
    const start = Math.max(interval.start.getTime(), window.start.getTime());
    const end = Math.min(interval.end.getTime(), window.end.getTime());
    if (end <= start) continue;
    const list = byEmployee.get(interval.employeeId) ?? [];
    list.push([start, end]);
    byEmployee.set(interval.employeeId, list);
  }
  const minutes = new Map<string, number>();
  for (const [employeeId, list] of byEmployee) {
    list.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [runStart, runEnd] = list[0];
    for (const [start, end] of list.slice(1)) {
      if (start <= runEnd) runEnd = Math.max(runEnd, end);
      else { total += runEnd - runStart; [runStart, runEnd] = [start, end]; }
    }
    total += runEnd - runStart;
    const rounded = Math.round(total / MINUTE_MS);
    if (rounded > 0) minutes.set(employeeId, rounded);
  }
  return minutes;
}

export type TipPerson = { employeeId: string; group: TipGroup; minutes: number };
export type TipShare = TipPerson & { amountCents: number };

/**
 * `cents` over `people` in proportion to their minutes, largest remainder:
 * everyone gets the floor of their exact share, and the cents left over go one
 * each to the largest remainders — ties to more minutes, then the lower
 * employee id — so the shares always sum to `cents` and the same input always
 * gives the same answer. Integer arithmetic only: `cents × minutes` stays far
 * below 2^53 (10^7 cents × 62 days of minutes per person).
 */
export function largestRemainder(cents: number, people: { employeeId: string; minutes: number }[]): Map<string, number> {
  const totalMinutes = people.reduce((sum, person) => sum + person.minutes, 0);
  const shares = new Map<string, number>();
  if (totalMinutes === 0) {
    for (const person of people) shares.set(person.employeeId, 0);
    return shares;
  }
  const exact = people.map((person) => ({
    ...person,
    floor: Math.floor((cents * person.minutes) / totalMinutes),
    remainder: (cents * person.minutes) % totalMinutes,
  }));
  let left = cents - exact.reduce((sum, person) => sum + person.floor, 0);
  const order = [...exact].sort((a, b) => b.remainder - a.remainder || b.minutes - a.minutes
    || (a.employeeId < b.employeeId ? -1 : a.employeeId > b.employeeId ? 1 : 0));
  for (const person of order) {
    shares.set(person.employeeId, person.floor + (left > 0 ? 1 : 0));
    if (left > 0) left -= 1;
  }
  return shares;
}

export type TipSplit =
  | { ok: true; kitchenCents: number; staffCents: number; shares: TipShare[] }
  | { ok: false; error: 'group_without_hours'; groups: TipGroup[] };

/**
 * The whole pool: kitchen gets `round-half-up(total × bp / 10000)`, staff the
 * rest, and each group is shared by minutes. A group owed money with nobody's
 * minutes in it is refused, never silently handed to the other group; a group
 * owed nothing still lists its people at zero. Shares come back in the order
 * the people were given.
 */
export function splitTips(totalCents: number, kitchenBasisPoints: number, people: TipPerson[]): TipSplit {
  const kitchenCents = Math.floor((totalCents * kitchenBasisPoints + 5000) / 10_000);
  const staffCents = totalCents - kitchenCents;
  const groups = { kitchen: kitchenCents, staff: staffCents } as const;
  const empty = (['kitchen', 'staff'] as const).filter((group) => groups[group] > 0
    && people.every((person) => person.group !== group || person.minutes === 0));
  if (empty.length > 0) return { ok: false, error: 'group_without_hours', groups: empty };

  const amounts = new Map<string, number>();
  for (const group of ['kitchen', 'staff'] as const) {
    for (const [id, cents] of largestRemainder(groups[group], people.filter((person) => person.group === group))) {
      amounts.set(id, cents);
    }
  }
  return {
    ok: true,
    kitchenCents,
    staffCents,
    shares: people.map((person) => ({ ...person, amountCents: amounts.get(person.employeeId) ?? 0 })),
  };
}
