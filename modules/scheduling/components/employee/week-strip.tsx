import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { dayFormat } from '@/lib/i18n/dates';
import { addDays } from '@/lib/dates';
import { shiftHours } from '@/modules/scheduling/rules/interval';
import { localParts } from '@/modules/scheduling/rules/zoned';
import type { MyShift } from '@/modules/scheduling/server/employee-read';

export { addDays };

/** The local date a shift belongs to on the strip: the day it starts. */
export const shiftDate = (shift: MyShift, timeZone: string) => localParts(new Date(shift.startsAt), timeZone).date;

/**
 * The employee home's week at a glance (§3.8): today and the six days after
 * it, each with the hours scheduled that day. Each day is a link carrying
 * `?day=` so the agenda under it is in the URL, not in client state; today is
 * the accent circle, the chosen day a ring.
 */
export async function WeekStrip({ shifts, today, selected, timeZone, locale }: {
  shifts: MyShift[];
  today: string;
  selected: string | null;
  timeZone: string;
  locale: string;
}) {
  const t = await getTranslations('EmployeePortal');
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const hoursByDay = new Map<string, number>();
  for (const shift of shifts) {
    const date = shiftDate(shift, timeZone);
    // Paid hours: a planned unpaid break is left out (ADR 0059).
    hoursByDay.set(date, (hoursByDay.get(date) ?? 0) + shiftHours(shift));
  }
  const utc = (date: string) => new Date(`${date}T00:00:00Z`);
  const weekday = dayFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const long = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));

  return (
    <nav aria-label={t('weekTitle')} className="grid grid-cols-7 gap-1">
      {days.map((date) => {
        const hours = hoursByDay.get(date);
        const label = hours ? t('weekHours', { hours: number.format(hours) }) : null;
        const circle = date === today
          ? 'bg-accent text-[var(--on-accent)]'
          : date === selected ? 'ring-2 ring-accent' : '';
        return (
          <Link
            key={date}
            href={`/employee?day=${date}`}
            scroll={false}
            aria-current={date === selected ? 'date' : undefined}
            aria-label={`${long.format(utc(date))}, ${label ?? t('weekFree')}`}
            className="flex min-h-[4.5rem] touch-manipulation select-none flex-col items-center justify-center gap-1 rounded-md py-1 transition-colors duration-150 ease-out [-webkit-tap-highlight-color:transparent] active:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:active:bg-zinc-800"
          >
            <span aria-hidden className="text-xs font-medium text-zinc-600 dark:text-zinc-400">{weekday.format(utc(date))}</span>
            <span aria-hidden className={`inline-flex size-10 items-center justify-center rounded-full text-lg font-medium tabular-nums ${circle}`}>
              {Number(date.slice(8))}
            </span>
            <span aria-hidden className={`text-xs tabular-nums ${label ? '' : 'text-zinc-400 dark:text-zinc-600'}`}>{label ?? '–'}</span>
          </Link>
        );
      })}
    </nav>
  );
}
