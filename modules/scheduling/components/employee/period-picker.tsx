'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { dayFormat } from '@/lib/i18n/dates';
import motion from './availability-motion.module.css';
import actions from './employee-actions.module.css';

const arrow = `${actions.action} inline-flex size-11 touch-manipulation items-center justify-center rounded-md [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-30`;

/**
 * A month to pick a period on: tap the first day, then the last. One tap is
 * a single day; the tap after a finished period, or on a day before the first,
 * starts over from that day.
 * Days outside `min`–`max` cannot be picked; `marked` dots the days that
 * already hold an entry.
 */
export function PeriodPicker({ start, end, min, max, marked, disabled = false, onChange }: {
  start: string;
  end: string;
  min: string;
  max: string;
  marked: Set<string>;
  disabled?: boolean;
  onChange: (start: string, end: string) => void;
}) {
  const t = useTranslations('EmployeeAvailability');
  const locale = useLocale();
  const [month, setMonth] = useState((start || min).slice(0, 7));
  // True between the first tap and the second, which then ends the period.
  const [open, setOpen] = useState(false);
  const [year, index] = month.split('-').map(Number);
  const shift = (by: number) => new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
  const title = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const full = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  // Monday first; 2024-01-01 was a Monday.
  const lead = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7;
  const days = Array.from({ length: new Date(Date.UTC(year, index, 0)).getUTCDate() }, (_, day) => `${month}-${String(day + 1).padStart(2, '0')}`);

  function pick(date: string) {
    const ending = open && date > start;
    onChange(ending ? start : date, date);
    setOpen(!ending);
  }

  return (
    <div role="group" aria-label={t('pickPeriod')}>
      <div className="flex items-center justify-between">
        <button type="button" className={arrow} aria-label={t('previousMonth')} disabled={disabled || month <= min.slice(0, 7)} onClick={() => setMonth(shift(-1))}><CaretLeft size={16} {...icon} /></button>
        <p aria-live="polite" className="text-sm font-medium first-letter:uppercase">{title}</p>
        <button type="button" className={arrow} aria-label={t('nextMonth')} disabled={disabled || month >= max.slice(0, 7)} onClick={() => setMonth(shift(1))}><CaretRight size={16} {...icon} /></button>
      </div>
      <div className="grid grid-cols-7 gap-y-1 text-center">
        {Array.from({ length: 7 }, (_, day) => (
          <span key={day} aria-hidden className="py-1 text-xs text-zinc-600 dark:text-zinc-400">{weekday.format(new Date(Date.UTC(2024, 0, 1 + day)))}</span>
        ))}
        {Array.from({ length: lead }, (_, blank) => <span key={blank} />)}
        {days.map((date) => {
          const chosen = Boolean(start) && date >= start && date <= (end || start);
          const ends = date === start || date === end;
          return (
            <button key={date} type="button" aria-pressed={chosen} disabled={disabled || date < min || date > max} onClick={() => pick(date)}
              aria-label={`${full.format(new Date(`${date}T00:00:00Z`))}${marked.has(date) ? `, ${t('hasEntry')}` : ''}`}
              className={`relative flex min-h-11 touch-manipulation items-center justify-center text-sm tabular-nums [-webkit-tap-highlight-color:transparent] focus-visible:z-[1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:text-zinc-400 dark:disabled:text-zinc-600 ${actions.action} ${ends ? 'font-semibold text-[var(--on-accent)]' : ''}`}>
              <span aria-hidden data-selected={chosen} className={`${motion.selection} absolute inset-0 ${ends ? 'rounded-md bg-accent' : 'bg-zinc-200 dark:bg-zinc-800'}`} />
              <span className="relative">{Number(date.slice(8))}</span>
              {marked.has(date) && <span aria-hidden className={`absolute bottom-1.5 size-1 rounded-full ${ends ? 'bg-[var(--on-accent)]' : 'bg-zinc-500'}`} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
