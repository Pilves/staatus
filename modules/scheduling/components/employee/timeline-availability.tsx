'use client';

import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import Link from 'next/link';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { MyAvailabilityEntry } from '@/modules/scheduling/server/employee-availability';
import { buttonClass, checkboxClass, checkboxLabelClass, fieldClass, labelClass, secondaryButtonClass } from '@/components/kit/form-styles';

/** A native disclosure for one employee-owned date; the API enforces all refusals. */
export function TimelineAvailability({ date, entry }: { date: string; entry?: MyAvailabilityEntry }) {
  const t = useTranslations('EmployeeAvailability');
  const calendar = useTranslations('EmployeeTeamCalendar');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
  const [available, setAvailable] = useState(entry?.available ?? false);
  const [startDate, setStartDate] = useState(date);
  const [endDate, setEndDate] = useState(date);
  const [allDay, setAllDay] = useState(!entry?.startTime);
  const [start, setStart] = useState(entry?.startTime ?? '08:00');
  const [end, setEnd] = useState(entry?.endTime ?? '17:00');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
  // The timeline can show a full month of editable days. Mount each native
  // dialog on its first opening, then let showModal focus the committed form.
  useLayoutEffect(() => {
    if (anchor) dialog.current?.showModal();
  }, [anchor]);

  async function save(event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement>, clear = false) {
    event.preventDefault();
    if (pending) return;
    setPending(true); setError(null);
    try {
      const response = await fetch(clear ? `/api/employee/me/availability?id=${entry?.id}` : '/api/employee/me/availability', {
        method: clear ? 'DELETE' : 'POST', headers: { 'content-type': 'application/json' },
        ...(clear ? {} : { body: JSON.stringify({ available, startDate, endDate, startTime: allDay ? null : start, endTime: allDay ? null : end }) }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { error?: string } | null;
        setError(result?.error ?? 'unavailable');
      } else {
        dialog.current?.close();
        router.refresh();
      }
    } catch { setError('unavailable'); } finally { setPending(false); }
  }
  const refusal = error === 'out_of_range' || error === 'on_leave' || error === 'already_set' || error === 'invalid_request' ? error : 'unavailable';
  return <>
    <button type="button" aria-label={calendar('editAvailability', { day })} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 360)), top: Math.max(8, Math.min(rect.bottom, window.innerHeight - 420)) });
    }} className={`flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded break-words text-xs after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-accent ${entry?.available ? 'text-accent before:pointer-events-none before:absolute before:inset-0 before:bg-accent/15' : 'text-zinc-500'}`}>
      {entry ? t(entry.available ? 'available' : 'unavailable') : <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">+</span>}
    </button>
    {anchor && <dialog ref={dialog} aria-label={calendar('editAvailability', { day })} style={anchor} onCancel={event => { if (pending) event.preventDefault(); }} onClick={event => {
      if (pending || event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
    }} className="fixed m-0 max-h-[calc(100dvh-1rem)] w-[min(22rem,calc(100vw-1rem))] overflow-auto rounded-xl border border-zinc-300 bg-zinc-50 p-5 text-zinc-950 shadow-xl backdrop:bg-black/30 backdrop:backdrop-blur-[2px] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50">
    <form onSubmit={save} className="space-y-5">
      <div><p className="text-base font-medium">{t('title')}</p><p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{day}</p></div>
      <div className="grid grid-cols-2 gap-3">
        <label className={labelClass}>{t('fromDate')}<input className={`${fieldClass} mt-2`} type="date" required disabled={pending} min={date} value={startDate} onChange={event => { const next = event.target.value; setStartDate(next); if (endDate < next) setEndDate(next); setError(null); }} /></label>
        <label className={labelClass}>{t('toDate')}<input className={`${fieldClass} mt-2`} type="date" required disabled={pending} min={startDate || date} value={endDate} onChange={event => { setEndDate(event.target.value); setError(null); }} /></label>
      </div>
      <fieldset><legend className="mb-2 text-sm font-medium">{t('type')}</legend>
        <div className="grid grid-cols-2 gap-2">{[false, true].map(value => <label key={String(value)} className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm ${available === value ? 'border-accent bg-accent/10' : 'border-zinc-300 dark:border-zinc-700'}`}><input className={checkboxClass} type="radio" name={`${id}-type`} disabled={pending} checked={available === value} onChange={() => setAvailable(value)} /> {t(value ? 'available' : 'unavailable')}</label>)}</div>
      </fieldset>
      <label className={checkboxLabelClass}><input className={checkboxClass} type="checkbox" disabled={pending} checked={allDay} onChange={event => setAllDay(event.target.checked)} /> {t('allDay')}</label>
      {!allDay && <div className="grid grid-cols-2 gap-3"><label className={labelClass}>{t('fromTime')}<input className={`${fieldClass} mt-2`} aria-label={t('fromTime')} type="time" disabled={pending} value={start} onChange={event => setStart(event.target.value)} required /></label><label className={labelClass}>{t('toTime')}<input className={`${fieldClass} mt-2`} aria-label={t('toTime')} type="time" disabled={pending} value={end} onChange={event => setEnd(event.target.value)} required /></label></div>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error === 'on_shift' ? <>{calendar('shiftRefusal')} <Link className="underline" href={employeeExchangeHref()}>{calendar('swaps')}</Link></> : t(`error_${refusal}`)}</p>}
      <div className="flex flex-wrap gap-3"><button disabled={pending} className={buttonClass} type="submit">{t(pending ? 'saving' : 'save')}</button><button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => dialog.current?.close()}>{calendar('close')}</button>{entry && <button disabled={pending} type="button" className={secondaryButtonClass} onClick={event => void save(event, true)}>{calendar('clear')}</button>}</div>
    </form>
    </dialog>}
  </>;
}
