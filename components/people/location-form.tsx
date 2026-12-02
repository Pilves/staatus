'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty } from '@/components/kit/panel';
import { buttonClass, fieldClass, helpClass, labelClass, useFormSubmit } from '../kit/form-kit';

type Location = { id: string; name: string; accountingPeriodWeeks: number | null; gcalCalendarId: string | null };

// Mirrors the server check in `lib/people/locations.ts`: the API answers a
// plain 400, so naming the field is the form's job.
const calendarIdPattern = /^[^\s@\0]+@[^\s@\0]+\.[^\s@\0]+$/;

/**
 * `calendarEmail` is the service account to share with; null hides the field (no calendar credentials).
 * `extraWeeksHelp` adds a second line under the accounting-period field — the Setup page uses it for the
 * generator-impact explanation that the checklist already shows above this same form, so it stays optional.
 */
export function LocationForm({ location, calendarEmail, extraWeeksHelp, calendarConnectAvailable = false, calendarConnected = false, inline = false }: { inline?: boolean; calendarConnectAvailable?: boolean; /** A Google connection row exists, so the helper says manage rather than connect. */ calendarConnected?: boolean; location?: Location; calendarEmail: string | null; extraWeeksHelp?: string }) {
  const t = useTranslations('OwnerLocations');
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  // In a Setup panel a save closes it; on the setup checklist this is a no-op.
  const { close, confirmDiscard } = usePanel();
  const router = useRouter();
  const [name, setName] = useState(location?.name ?? '');
  const [weeks, setWeeks] = useState(String(location?.accountingPeriodWeeks ?? 'month'));
  const [periodMode, setPeriodMode] = useState<'month' | 'week' | 'custom'>(location?.accountingPeriodWeeks == null ? 'month' : location.accountingPeriodWeeks === 1 ? 'week' : 'custom');
  const [calendarId, setCalendarId] = useState(location?.gcalCalendarId ?? '');
  const [calendarError, setCalendarError] = useState(false);
  const dirty = name !== (location?.name ?? '')
    || weeks !== String(location?.accountingPeriodWeeks ?? 'month')
    || calendarId !== (location?.gcalCalendarId ?? '');
  usePanelDirty(dirty);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = calendarId.trim();
    if (!inline && calendarEmail && trimmed && !calendarIdPattern.test(trimmed)) {
      setCalendarError(true);
      return;
    }
    // Without calendar credentials the field is absent, so the stored id is left alone.
    const body = { name, accountingPeriodWeeks: weeks === 'month' ? null : Number(weeks), ...(!inline && calendarEmail && !calendarConnectAvailable && { gcalCalendarId: trimmed || null }) };
    if (location) {
      await send(`/api/owner/locations/${location.id}`, body, 'location', close, 'PATCH');
    } else {
      await send('/api/owner/locations', body, 'location', () => {
        setName('');
        setWeeks('month');
        setPeriodMode('month');
        setCalendarId('');
        close();
      });
    }
  }


  const save = <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(pending ? 'saving' : location ? 'update' : 'create')}</button>;
  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {/* Inline on Settings › Locations, one row per location: name, period and Save side by side. */}
      <div className={`grid ${inline ? 'grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:gap-5' : 'gap-5 sm:grid-cols-2'}`}>
        <div className="min-w-0 space-y-2">
          <label htmlFor={`${id}-name`} className={labelClass}>{t('name')}</label>
          <input id={`${id}-name`} name="name" type="text" required maxLength={200} disabled={pending} value={name} onChange={(event) => { setName(event.target.value); clear(); }} className={fieldClass} />
        </div>
        <div className="min-w-0 space-y-2">
          <label htmlFor={`${id}-weeks`} className={labelClass}>{t('accountingPeriodWeeks')}</label>
          <select id={`${id}-weeks`} name="accountingPeriodMode" required disabled={pending} value={periodMode}
            aria-describedby={extraWeeksHelp ? `${id}-weeks-extra-help` : undefined}
            onChange={(event) => { const mode = event.target.value as 'month' | 'week' | 'custom'; setPeriodMode(mode); setWeeks(mode === 'month' ? 'month' : mode === 'week' ? '1' : '4'); clear(); }} className={fieldClass}>
            <option value="month">{t('calendarMonth')}</option>
            <option value="week">{t('customWeeks', { weeks: 1 })}</option>
            <option value="custom">{t('customPeriod')}</option>
          </select>
          {periodMode === 'custom' && <div className="space-y-2"><label htmlFor={`${id}-custom-weeks`} className={labelClass}>{t('customWeeksLabel')}</label><input id={`${id}-custom-weeks`} type="number" min={1} max={52} step={1} required disabled={pending} value={weeks} onChange={event => { setWeeks(event.target.value); clear(); }} className={fieldClass} /></div>}
          {!inline && extraWeeksHelp && <p id={`${id}-weeks-extra-help`} className={helpClass}>{extraWeeksHelp}</p>}
        </div>
        {inline && extraWeeksHelp && <p id={`${id}-weeks-extra-help`} className={`${helpClass} sm:col-start-2 sm:row-start-2`}>{extraWeeksHelp}</p>}
        {/* Down by a label line and its gap, level with the fields. */}
        {inline && (dirty || pending) && <div className="sm:col-start-3 sm:row-start-1 sm:pt-[calc(1.25rem_+_var(--spacing)*2)]">{save}</div>}
      </div>
      {!inline && (calendarEmail && !calendarConnectAvailable ? (
        <div className="space-y-2">
          <label htmlFor={`${id}-calendar`} className={labelClass}>{t('calendarId')}</label>
          <input id={`${id}-calendar`} name="gcalCalendarId" type="text" maxLength={320} autoComplete="off" spellCheck={false} disabled={pending} value={calendarId}
            aria-describedby={`${id}-calendar-help${calendarError ? ` ${id}-calendar-error` : ''}`} aria-invalid={calendarError || undefined}
            onChange={(event) => { setCalendarId(event.target.value); setCalendarError(false); clear(); }} className={fieldClass} />
          <p id={`${id}-calendar-help`} className={`${helpClass} [overflow-wrap:anywhere]`}>{t('calendarIdHelp', { email: calendarEmail })}</p>
          {calendarError && <p id={`${id}-calendar-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('calendarIdInvalid')}</p>}
        </div>
      ) : <p className={helpClass}>{calendarConnectAvailable
        ? t.rich(calendarConnected ? 'calendarManageHelp' : 'calendarConnectHelp', { link: (chunks) => (
          <Link href="/owner/setup?section=calendar" className="underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
            onNavigate={(event) => { if (!confirmDiscard(() => router.push('/owner/setup?section=calendar'))) event.preventDefault(); }}>{chunks}</Link>
        ) })
        : t('calendarNotEnabled')}</p>)}
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(location ? 'updated' : 'created')}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      {!inline && (!location || dirty || pending) && <div className="flex flex-wrap gap-3">{save}</div>}
    </form>
  );
}
