'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { ArrowLineDown } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { usePanel, usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { useRequestsStage } from '@/components/kit/native/requests-stage';
import {
  buttonClass, checkboxClass, checkboxLabelClass, fieldClass, labelClass, secondaryButtonClass, useFormSubmit,
} from '@/components/kit/form-kit';
import { dayFormat } from '@/lib/i18n/dates';
import type { DayOffShift } from '@/modules/scheduling/server/employee-days-off';
import { ShiftOfferNote, useShiftOffers } from './shift-offer';
import { useDelayedPending } from './use-delayed-pending';
import styles from './employee-actions.module.css';
import motion from './availability-motion.module.css';
import { PeriodPicker } from '@/modules/scheduling/components/employee/period-picker';

const alertClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';
const statusClass = 'text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300';
const refusals = ['out_of_range', 'on_leave', 'already_set', 'on_shift', 'invalid_request'] as const;
type Refusal = (typeof refusals)[number] | 'unavailable';

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * One entry, by the day or by the hour, in the portal's panel: type, dates,
 * All day and the hours, as the rest of the product's editors lay them out.
 * Either type starts as the whole day: the hours show only once
 * All day is switched off, so Available no longer saves 08:00–17:00 unasked.
 */
export function AvailabilityForm({ available, today, lastDay, marked }: { available: boolean; today: string; lastDay: string; marked: string[] }) {
  useRequestsStage(true);
  const t = useTranslations('EmployeeAvailability');
  const locale = useLocale();
  const timeZone = useTimeZone();
  const panel = usePanel();
  const router = useRouter();
  const id = useId();
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [allDay, setAllDay] = useState(true);
  const [startTime, setStartTime] = useState('08:00');
  const [endTime, setEndTime] = useState('17:00');
  const [pending, setPending] = useState(false);
  const showPending = useDelayedPending(pending);
  const [error, setError] = useState<{ code: Refusal; shift?: DayOffShift } | null>(null);
  const offers = useShiftOffers();
  const pendingRequest = useRef(false);
  const saveSection = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [reviewing, setReviewing] = useState(false);
  const setPanelPending = usePanelPending();
  const markSaved = usePanelDirty(startDate !== today || endDate !== today ||
    !allDay || startTime !== '08:00' || endTime !== '17:00');

  // A window that ends at or before it starts runs past midnight.
  const span = (minutes(endTime) - minutes(startTime) + 1440) % 1440;
  const hours = Math.floor(span / 60);
  const rest = span % 60;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingRequest.current) return;
    pendingRequest.current = true;
    setPanelPending(true);
    setPending(true);
    setError(null);
    try {
      const response = await fetch('/api/employee/me/availability', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          available, startDate, endDate: endDate < startDate ? startDate : endDate,
          startTime: allDay ? null : startTime, endTime: allDay ? null : endTime,
        }),
      });
      const result = await response.json().catch(() => null) as { error?: string; shift?: DayOffShift } | null;
      if (response.ok) {
        markSaved();
        panel.close();
        router.refresh();
        return;
      }
      const code = refusals.find((value) => value === result?.error) ?? 'unavailable';
      setError({ code, shift: result?.shift });
    } catch {
      setError({ code: 'unavailable' });
    } finally {
      pendingRequest.current = false;
      setPanelPending(false);
      setPending(false);
    }
  }

  // A range can cover several shifts; the refusal names the first, and that
  // is the one the warning offers.
  const shift = error?.code === 'on_shift' ? error.shift : undefined;
  // 24-hour, in the same zone as the day beside it.
  const time = dayFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  // What Save writes, in one line: the sheet opens filled in, so the default
  // must be readable before it is saved.
  const dayShort = dayFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const dayOf = (date: string) => (!date ? '' : date === today ? t('today') : dayShort.format(new Date(`${date}T00:00:00Z`)));
  const summary = t('summary', {
    type: t(available ? 'available' : 'unavailable'),
    when: startDate && endDate && endDate > startDate ? `${dayOf(startDate)} – ${dayOf(endDate)}` : dayOf(startDate),
    hours: allDay ? t('allDay') : `${startTime}–${endTime}`,
  });

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-6 [&_input]:scroll-mb-24 [&_[role=alert]]:scroll-mb-24">
      {/* The month picks the period by thumb; the two fields below say it exactly and take a typed date. */}
      <PeriodPicker start={startDate} end={endDate} min={today} max={lastDay} marked={new Set(marked)} disabled={pending}
        onChange={(start, end) => { setStartDate(start); setEndDate(end); setError(null); }} />

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor={`${id}-from`} className={labelClass}>{t('fromDate')}</label>
          <input id={`${id}-from`} type="date" required disabled={pending} min={today} max={lastDay} value={startDate}
            onChange={(event) => { setStartDate(event.target.value); if (endDate < event.target.value) setEndDate(event.target.value); setError(null); }}
            className={fieldClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-to`} className={labelClass}>{t('toDate')}</label>
          <input id={`${id}-to`} type="date" required disabled={pending} min={startDate || today} max={lastDay} value={endDate}
            onChange={(event) => { setEndDate(event.target.value); setError(null); }} className={fieldClass} />
        </div>
      </div>

      <label className={checkboxLabelClass}>
        <input type="checkbox" role="switch" checked={allDay} disabled={pending}
          onChange={(event) => { setAllDay(event.target.checked); setError(null); }} className={checkboxClass} />
        {t('allDay')}
      </label>

      <div className={`${motion.fields} space-y-2`} data-open={!allDay}>
        {!allDay && <>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <label htmlFor={`${id}-start`} className={labelClass}>{t('fromTime')}</label>
              <input id={`${id}-start`} type="time" required disabled={pending} value={startTime}
                onChange={(event) => { setStartTime(event.target.value); setError(null); }} className={`${fieldClass} tabular-nums`} />
            </div>
            <div className="space-y-2">
              <label htmlFor={`${id}-end`} className={labelClass}>{t('toTime')}</label>
              <input id={`${id}-end`} type="time" required disabled={pending} value={endTime}
                onChange={(event) => { setEndTime(event.target.value); setError(null); }} className={`${fieldClass} tabular-nums`} />
            </div>
          </div>
          <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
            {span === 0 ? t('sameTime') : t('perDay', { hours, minutes: rest })}
          </p>
        </>}
      </div>

      {error && (shift ? (
        // Still the refusal until the offer is made; then it is a confirmation.
        <p tabIndex={-1} {...(['offered', 'taken'].includes(offers.outcomes.get(shift.id) ?? '') ? { role: 'status', className: statusClass } : { role: 'alert', className: alertClass })}>
          <ShiftOfferNote key={shift.id} shiftId={shift.id} offers={offers}>
            {t('error_on_shift', {
              date: dayFormat(locale, { day: 'numeric', month: 'long', timeZone }).format(new Date(shift.startsAt)),
              start: time.format(new Date(shift.startsAt)), end: time.format(new Date(shift.endsAt)), place: shift.locationName,
            })}
          </ShiftOfferNote>
        </p>
      ) : <p tabIndex={-1} role="alert" className={alertClass}>{t(`error_${error.code === 'on_shift' ? 'unavailable' : error.code}`)}</p>)}
      <div ref={saveSection} tabIndex={-1} className="space-y-3 focus:outline-none">
        <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{summary}</p>
        <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      </div>
      <div className="sticky -bottom-6 z-10 -mx-6 border-t border-zinc-300 bg-zinc-50 px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:static sm:mx-0 sm:border-0 sm:p-0 dark:border-zinc-700 dark:bg-zinc-950">
        <button ref={saveButton} type="submit" disabled={pending || (!allDay && span === 0)} aria-busy={pending} className={`${buttonClass} ${styles.action} ${reviewing || pending ? '' : 'hidden sm:block'} w-full! [-webkit-tap-highlight-color:transparent]`}>{t(showPending ? 'saving' : 'save')}</button>
        {!reviewing && !pending && <button type="button" className={`${buttonClass} inline-flex w-full! items-center justify-center gap-2 sm:hidden`} onClick={() => {
          flushSync(() => setReviewing(true));
          saveSection.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
          (saveButton.current?.disabled ? saveSection.current : saveButton.current)?.focus({ preventScroll: true });
        }}><ArrowLineDown size={18} {...icon} />{t('reviewAndSave')}</button>}
      </div>
    </form>
  );
}

/** Removes one of the employee's own entries; the list is the confirmation. */
export function RemoveAvailabilityButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations('EmployeeAvailability');
  const { pending, error, feedback, sendDelete } = useFormSubmit();
  const showPending = useDelayedPending(pending);
  return (
    <div className="flex flex-col items-end gap-1">
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <button type="button" disabled={pending} onClick={() => void sendDelete(`/api/employee/me/availability?id=${id}`)}
        className={`${secondaryButtonClass} ${styles.action} [-webkit-tap-highlight-color:transparent]`}>
        {t(showPending ? 'saving' : 'remove')}<span className="sr-only"> {label}</span>
      </button>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className={alertClass}>{t('error_unavailable')}</p>}
    </div>
  );
}
