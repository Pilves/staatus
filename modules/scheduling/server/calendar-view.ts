import type { GridShift } from './grid';
import type { PeriodSummary } from './periods';
import { addDays } from './schedule-view';

export type CalendarChange = {
  kind: 'added' | 'changed' | 'removed';
  before?: GridShift;
  after?: GridShift;
  periodId: string;
};
/**
 * Copied ids are different. Pair identical slots/holders before changed holders.
 * A new planned break on the same slot and holder reads as changed (ADR 0059).
 */
export function calendarChanges(
  periodId: string,
  working: GridShift[],
  live: GridShift[],
): CalendarChange[] {
  const spare = [...live].sort((a, b) => a.id.localeCompare(b.id));
  const sorted = [...working].sort((a, b) => a.id.localeCompare(b.id));
  const slot = (a: GridShift, b: GridShift) =>
    a.roleId === b.roleId && a.startsAt === b.startsAt && a.endsAt === b.endsAt;
  const paired = new Map<string, GridShift>();
  for (const s of sorted) {
    const i = spare.findIndex(
      (p) => slot(s, p) && s.employeeId === p.employeeId && (s.breakMinutes ?? 0) === (p.breakMinutes ?? 0),
    );
    if (i >= 0) paired.set(s.id, spare.splice(i, 1)[0]);
  }
  const changes: CalendarChange[] = [];
  for (const s of sorted) {
    if (paired.has(s.id)) continue;
    const i = spare.findIndex((p) => slot(s, p));
    changes.push(
      i >= 0
        ? { kind: 'changed', periodId, before: spare.splice(i, 1)[0], after: s }
        : { kind: 'added', periodId, after: s },
    );
  }
  return [
    ...changes,
    ...spare.map((before) => ({ kind: 'removed' as const, periodId, before })),
  ];
}
/**
 * Whether two sides `calendarChanges` finds equal still differ in a note. A
 * note is no shift change (§3.1), so it is not listed there, but a
 * draft that changes one still has something to publish.
 */
export function notesChanged(working: GridShift[], live: GridShift[]) {
  const keys = (shifts: GridShift[]) => shifts
    .map((s) => JSON.stringify([s.roleId, s.startsAt, s.endsAt, s.employeeId, s.note ?? null]))
    .sort().join('\n');
  return keys(working) !== keys(live);
}
/**
 * Changes neither side of which is in view (dates and role filter), and the
 * next one to show: the first past the view, else the earliest, so repeated
 * jumps walk every changed date instead of bouncing between neighbours.
 */
export function outsideChanges(changes: CalendarChange[], from: string, to: string, roleId: string) {
  const shown = (s?: GridShift) => !!s && s.date >= from && s.date <= to && (roleId === 'all' || s.roleId === roleId);
  const outside = changes
    .filter((c) => !shown(c.before) && !shown(c.after))
    .map((c) => (c.after ?? c.before)!)
    .sort((a, b) => a.date.localeCompare(b.date));
  return { count: outside.length, next: outside.find((s) => s.date > to) ?? outside[0] };
}
export function currentPeriods(periods: PeriodSummary[]) {
  const ranges = new Map<string, PeriodSummary>();
  for (const p of periods) {
    if (p.status === 'superseded') continue;
    const key = `${p.locationId}:${p.startDate}:${p.endDate}`;
    if (!ranges.has(key) || ranges.get(key)!.version < p.version)
      ranges.set(key, p);
  }
  return [...ranges.values()].sort((a, b) =>
    a.startDate.localeCompare(b.startDate),
  );
}
export function calendarDates(date: string, view: string) {
  const month = date.slice(0, 7);
  const from =
    view === 'week'
      ? addDays(date, -((new Date(date + 'T12:00Z').getUTCDay() + 6) % 7))
      : month + '-01';
  const monthEnd = new Date(month + '-01T12:00:00Z');
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const to =
    view === 'week' ? addDays(from, 6) : monthEnd.toISOString().slice(0, 10);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { from, to, days };
}
/**
 * The owner Schedule's Month view is a rolling window around its date rather than
 * one calendar month: it opens on the date (today unless one was picked) and
 * scrolls back a week and on five, across month ends (owner, 2026-10-27). Every
 * day is drawn for every person, so the window stays near a month's cost; with
 * 84 days the large-roster browser suite's server went down in CI.
 */
export function scheduleDates(date: string, view: string) {
  if (view === 'week') return calendarDates(date, view);
  const from = addDays(date, -7), to = addDays(date, 34);
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { from, to, days };
}
