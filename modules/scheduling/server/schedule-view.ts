import type { GridDay, GridShift, ScheduleGridView } from './grid';
import { shiftHours } from '../rules/interval';
import { addDays, DAY_MS } from '../../../lib/dates';

export type ScheduleView = 'week' | 'month';
export type SchedulePerson = { id: string; name: string };
const at = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
export { addDays };
const monday = (date: string) => addDays(date, -((at(date).getUTCDay() + 6) % 7));

function validDate(value: string | undefined): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(at(value).getTime()) && iso(at(value)) === value);
}

/** Calendar arithmetic stays on plain dates; shift durations use absolute instants. */
export function scheduleView(
  grid: ScheduleGridView,
  period: { startDate: string; endDate: string },
  query: { view?: string; date?: string; shift?: string },
  today: string,
) {
  const days = grid.weeks.flatMap((week) => week.days);
  const shifts = days.flatMap((day) => day.shifts);
  // Stray shifts remain reachable even if their date is outside the saved period.
  const occupied = days.filter((day) => day.inPeriod || day.shifts.length > 0);
  const from = occupied[0]?.date ?? period.startDate;
  const to = occupied.at(-1)?.date ?? period.endDate;
  const clamp = (date: string) => date < from ? from : date > to ? to : date;
  const linked = shifts.find((shift) => shift.id === query.shift);
  const date = linked?.date ?? clamp(validDate(query.date) ? query.date : today >= from && today <= to ? today : from);
  const view: ScheduleView = query.view === 'month' ? 'month' : 'week';
  const byDate = new Map(days.map((day) => [day.date, day]));
  const day = (date: string): GridDay => byDate.get(date) ?? {
    date, weekday: ((at(date).getUTCDay() + 6) % 7) + 1, inPeriod: false, shifts: [],
  };
  const weekStart = monday(date);
  const week = Array.from({ length: 7 }, (_, index) => day(addDays(weekStart, index)));
  const monthStart = `${date.slice(0, 7)}-01`;
  const nextMonthDate = at(monthStart);
  nextMonthDate.setUTCMonth(nextMonthDate.getUTCMonth() + 1);
  const nextMonth = iso(nextMonthDate);
  const monthEnd = addDays(nextMonth, -1);
  const calendarStart = monday(monthStart);
  const calendarEnd = addDays(monday(monthEnd), 6);
  const month = Array.from({ length: (at(calendarEnd).getTime() - at(calendarStart).getTime()) / DAY_MS + 1 },
    (_, index) => day(addDays(calendarStart, index)));
  // Only the weeks the period reaches: a three-day period is one row, not a month of empty ones.
  const reachable = (d: GridDay) => d.inPeriod || d.shifts.length > 0;
  const monthWeeks = month.filter((_, index) => month.slice(index - (index % 7), index - (index % 7) + 7).some(reachable));
  const previous = view === 'week' ? addDays(weekStart, -1) : addDays(monthStart, -1);
  const next = view === 'week' ? addDays(weekStart, 7) : nextMonth;
  return {
    view, date, from, to, shifts, week, month, monthWeeks, selectedDay: day(date), monthStart,
    previous: previous >= from ? clamp(previous) : null,
    next: next <= to ? clamp(next) : null,
    today: today >= from && today <= to ? today : null,
    firstOpen: shifts.find((shift) => shift.isOpen),
  };
}

export function scheduleHref(path: string, view: ScheduleView, date: string, shift?: string) {
  const params = new URLSearchParams({ view, date });
  if (shift) params.set('shift', shift);
  return `${path}?${params}`;
}

/** Assigned people remain visible after roster changes; split shifts count once each. */
export function schedulePeople(people: SchedulePerson[], shifts: GridShift[], locale: string) {
  const names = new Map(people.map((person) => [person.id, person.name]));
  const hours = new Map<string, number>();
  for (const shift of shifts) {
    if (!shift.employeeId) continue;
    if (!names.has(shift.employeeId)) names.set(shift.employeeId, shift.employeeName ?? '');
    // Working hours: a planned unpaid break is not paid (ADR 0059).
    hours.set(shift.employeeId, (hours.get(shift.employeeId) ?? 0) + shiftHours(shift));
  }
  return [...names].map(([id, name]) => ({ id, name, hours: hours.get(id) ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}
