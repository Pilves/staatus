import type { CalendarReview } from './calendar-publication';

type Diff = CalendarReview['periods'][number]['diff'];
type Line<K, S> = { kind: K; shift: S; nextDay: boolean };
export type ReviewLine =
  | Line<'added', Diff['added'][number]>
  | Line<'changed', Diff['changed'][number]>
  | Line<'removed', Diff['removed'][number]>
  | Line<'open', Diff['unfilled'][number]>
  | (Line<'retimed', Diff['added'][number] | Diff['unfilled'][number]> & { before: Diff['removed'][number]; beforeNextDay: boolean });

/**
 * One period's review laid out like the calendar: business-local days in
 * order, each day's shifts by start time. Changes lead; openings follow in
 * their own day groups (§3.1 step 3). The diff matches shifts by exact
 * time, so new hours arrive as a removal plus an addition; for the same person
 * and role on the same day the pair reads as one retimed line.
 */
export function reviewDays(period: { timeZone: string; diff: Diff; opened?: string[] }) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: period.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const day = (instant: Date) => {
    const part = Object.fromEntries(parts.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day}`;
  };
  const nextDay = (s: { start: Date; end: Date }) => day(s.end) > day(s.start);
  const removed = [...period.diff.removed];
  const opened = period.opened && new Set(period.opened);
  const openShifts = period.diff.unfilled.filter(shift => !opened || opened.has(shift.shiftId));
  const openLines = openShifts.map((shift): ReviewLine => {
    const same = (r: Diff['removed'][number]) => !r.employeeId && r.locationId === shift.locationId && r.roleId === shift.roleId;
    let index = shift.previousEmployeeId ? -1 : removed.findIndex(r => same(r) && day(r.start) === day(shift.start));
    if (index < 0 && !shift.previousEmployeeId && removed.filter(same).length === 1 && openShifts.filter(s => !s.previousEmployeeId && s.locationId === shift.locationId && s.roleId === shift.roleId).length === 1) index = removed.findIndex(same);
    if (index < 0) return { kind: 'open', shift, nextDay: nextDay(shift) };
    const [before] = removed.splice(index, 1);
    return { kind: 'retimed', shift, before, nextDay: nextDay(shift), beforeNextDay: nextDay(before) };
  });
  const lines: ReviewLine[] = [
    ...period.diff.added.map((shift): ReviewLine => {
      const same = (r: Diff['removed'][number]) => r.employeeId === shift.employeeId && r.locationId === shift.locationId && r.roleId === shift.roleId;
      let i = removed.findIndex(r => same(r) && day(r.start) === day(shift.start));
      if (i < 0 && removed.filter(same).length === 1 && period.diff.added.filter(s => s.employeeId === shift.employeeId && s.locationId === shift.locationId && s.roleId === shift.roleId).length === 1) i = removed.findIndex(same);
      if (i < 0) return { kind: 'added', shift, nextDay: nextDay(shift) };
      const [before] = removed.splice(i, 1);
      return { kind: 'retimed', shift, nextDay: nextDay(shift), before, beforeNextDay: nextDay(before) };
    }),
    ...period.diff.changed.map((shift) => ({ kind: 'changed' as const, shift, nextDay: nextDay(shift) })),
    ...openLines,
    ...removed.map((shift) => ({ kind: 'removed' as const, shift, nextDay: nextDay(shift) })),
  ];
  const group = (entries: ReviewLine[]) => {
    const days = new Map<string, ReviewLine[]>();
    for (const line of entries.sort((a, b) => new Date(a.shift.start).getTime() - new Date(b.shift.start).getTime())) {
      const date = day(line.shift.start);
      days.set(date, [...(days.get(date) ?? []), line]);
    }
    return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, entries]) => ({ date, lines: entries }));
  };
  return {
    changes: group(lines),
    openings: [],
  };
}
