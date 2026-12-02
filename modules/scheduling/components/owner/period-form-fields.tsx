'use client';

import Link from 'next/link';
import { upcomingMonths } from '../../server/period-presets';
import type { PeriodSummary } from '../../server/periods';
import { useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { formatDateRange } from '@/lib/i18n/dates';
import { buttonClass, fieldClass, helpClass, labelClass, selectClass, useFormSubmit } from '../../../../components/kit/form-kit';

type Location = { id: string; name: string; accountingPeriodWeeks?: number | null };
/** The period after a location's last one: same length, from the day after it ended. */
export type NextDates = Record<string, { startDate: string; endDate: string }>;

export type PeriodFormProps = {
  locations: Location[];
  next?: NextDates;
  today: string;
  periods?: PeriodSummary[];
  initialLocationId?: string;
  /** Keeps a containing dialog open while creation or navigation is pending. */
  onPendingChange?: (pending: boolean) => void;
  onCreated?: (period: PeriodSummary, created: boolean) => Promise<void>;
  submitLabel?: string;
  monthOnly?: boolean;
};

export function PeriodFormFields({ locations, next = {}, today, periods = [], initialLocationId, onPendingChange, onCreated, submitLabel, monthOnly = false }: PeriodFormProps) {
  const t = useTranslations('OwnerPeriods');
  const c = useTranslations('ScheduleCreation');
  const autoFill = useTranslations('CalendarAutoFill');
  const months = upcomingMonths(today);
  const initial = locations.find(l => l.id === initialLocationId)?.id ?? locations[0]?.id ?? '';
  const locale = useLocale();
  const id = useId();
  const router = useRouter();
  const { pending: requestPending, error, feedback, send, clear } = useFormSubmit();
  const [navigating, setNavigating] = useState(false);
  const pending = requestPending || navigating;
  const submitting = useRef(false);
  const [locationId, setLocationId] = useState(initial);
  const [startDate, setStartDate] = useState(months[1].startDate);
  const [endDate, setEndDate] = useState(months[1].endDate);

  const existing = periods.filter(p => p.locationId === locationId && p.startDate === startDate && p.endDate === endDate).sort((a,b) => b.version-a.version)[0];
  const weeks = locations.find(location => location.id === locationId)?.accountingPeriodWeeks;
  const maxEnd = weeks && startDate ? new Date(Date.parse(`${startDate}T12:00:00Z`) + (weeks * 7 - 1) * 86_400_000).toISOString().slice(0, 10) : null;
  const tooLong = Boolean(maxEnd && endDate && endDate > maxEnd);


  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || tooLong) return;
    submitting.current = true;
    onPendingChange?.(true);
    if (existing) {
      if (onCreated) {
        try { await onCreated(existing, false); } finally { submitting.current = false; onPendingChange?.(false); }
      } else { setNavigating(true); router.push(`/owner/periods/${existing.id}`); }
      return;
    }
    let saved = false;
    try {
      await send('/api/owner/periods', { locationId, startDate, endDate }, 'period', async (record) => {
        saved = true;
        if (onCreated) {
          try { await onCreated(record as PeriodSummary, true); } finally { submitting.current = false; onPendingChange?.(false); }
          return false;
        }
        setNavigating(true);
        router.push(`/owner/periods/${encodeURIComponent((record as { id: string }).id)}`);
      });
    } finally {
      if (!saved) {
        submitting.current = false;
        onPendingChange?.(false);
      }
    }
  }

  function pickLocation(value: string) {
    setLocationId(value);

    clear();
  }

  if (locations.length === 0) {
    return <p className={helpClass}>{t('noLocations')}</p>;
  }

  // Node's ICU and the browser's space a range differently (thin vs plain), and
  // this label renders on both; one kind of space keeps hydration matching.
  const rangeLabel = (start: string, end: string) => formatDateRange(locale, start, end).replace(/\s/g, ' ').replace(/\s*[–—]\s*/g, '–');
  const dates = startDate && endDate && endDate >= startDate
    ? rangeLabel(startDate, endDate)
    : null;

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-4">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <fieldset disabled={pending} className="flex flex-wrap gap-2">
        <legend className="mb-2 text-sm font-medium">{c('when')}</legend>
        {months.map(month => <button key={month.startDate} type="button"
          aria-pressed={startDate === month.startDate && endDate === month.endDate}
          className="min-h-11 rounded-md border border-zinc-300 px-3 text-sm aria-pressed:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-accent dark:border-zinc-700 dark:aria-pressed:bg-zinc-800"
          onClick={() => { setStartDate(month.startDate); setEndDate(month.endDate); clear(); }}>
          {month.offset === 0 ? `${c('thisMonth')} · ` : month.offset === 1 ? `${c('nextMonth')} · ` : ''}
          {new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month.startDate}T00:00:00Z`))}
        </button>)}
        {!monthOnly && next[locationId] && <button type="button" className="min-h-11 rounded-md border border-zinc-300 px-3 text-sm dark:border-zinc-700"
          onClick={() => { setStartDate(next[locationId].startDate); setEndDate(next[locationId].endDate); clear(); }}>{c('continue')}</button>}
      </fieldset>
      {!monthOnly && <p className={helpClass}>{c('custom')}</p>}
      <div className="flex flex-wrap items-end gap-3">
        {/* One location is no choice (P6). */}
        {locations.length > 1 && (
          <div className="w-full space-y-2 sm:w-48">
            <label htmlFor={`${id}-location`} className={labelClass}>{t('location')}</label>
            <select
              id={`${id}-location`}
              name="locationId"
              required
              disabled={pending}
              value={locationId}
              onChange={(e) => pickLocation(e.target.value)}
              className={selectClass}
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>{loc.name}</option>
              ))}
            </select>
          </div>
        )}
        {!monthOnly && <div className="min-w-36 flex-1 space-y-2 sm:max-w-44">
          <label htmlFor={`${id}-start`} className={labelClass}>{t('startDate')}</label>
          <input
            id={`${id}-start`}
            name="startDate"
            type="date"
            required
            disabled={pending}
            value={startDate}
            onChange={(e) => { setStartDate(e.target.value); clear(); }}
            className={fieldClass}
          />
        </div>}
        {!monthOnly && <div className="min-w-36 flex-1 space-y-2 sm:max-w-44">
          <label htmlFor={`${id}-end`} className={labelClass}>{t('endDate')}</label>
          <input
            id={`${id}-end`}
            name="endDate"
            type="date"
            required
            disabled={pending}
            min={startDate || undefined}
            value={endDate}
            onChange={(e) => { setEndDate(e.target.value); clear(); }}
            className={fieldClass}
          />
        </div>
        }
        {tooLong && maxEnd && <div className="w-full space-y-2 text-sm" role="status"><p>{autoFill('windowTooLong', { weeks: weeks! })}</p>{!monthOnly && <button type="button" disabled={pending} className="min-h-11 rounded-md border border-zinc-300 px-3 dark:border-zinc-700" onClick={() => { setEndDate(maxEnd); clear(); }}>{autoFill('useEnd', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${maxEnd}T00:00:00Z`)) })}</button>}</div>}
        <button type="submit" disabled={pending || tooLong} aria-busy={pending} className={buttonClass}>
          {pending ? t('saving') : submitLabel ?? (existing ? c('openExisting') : dates ? t('scheduleDates', { dates }) : t('create'))}
        </button>
      </div>
      {locationId && <p className={helpClass}>{c('positionsHelp')} {pending ? <span aria-disabled="true">{c('staffing')}</span> : <Link className="underline underline-offset-4" href={`/owner/locations/${encodeURIComponent(locationId)}/staffing`}>{c('staffing')}</Link>}</p>}
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
        </p>
      )}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
    </form>
  );
}
