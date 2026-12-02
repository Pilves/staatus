import { addDays, DAY_MS } from '../../../lib/dates';
import { calendarDates } from './calendar-view';

/** ISO weeks start Monday; week one contains the year's first Thursday. */
export function isoWeek(day: string) {
  const thursday = new Date(addDays(calendarDates(day, 'week').from, 3) + 'T12:00Z');
  const yearStart = new Date(`${thursday.getUTCFullYear()}-01-01T12:00Z`);
  return Math.ceil(((thursday.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
}

export function monthWeeks(month: string) {
  const { from, to } = calendarDates(month + '-01', 'month');
  const weeks: string[][] = [];
  for (let monday = calendarDates(from, 'week').from; monday <= to; monday = addDays(monday, 7))
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(monday, i)));
  return weeks;
}

/** Request the month in a date context: standalone short names vary across ICU versions. */
export function compactWeekDate(day: string, locale: string) {
  const month = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
    .formatToParts(new Date(day + 'T12:00Z')).find(part => part.type === 'month')!.value;
  return `${Number(day.slice(-2))} ${month}`;
}
