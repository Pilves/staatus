'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type FormError = 'unknownJurisdiction' | 'invalidTimeZone' | 'timeZoneLocked' | 'unauthorized' | 'forbidden' | 'notFound' | 'invalidRequest' | 'unavailable';
const selectClass = 'min-h-12 w-full rounded-md border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50';
const errorClass = 'text-sm leading-6 text-red-700 dark:text-red-300';

// Admin passes `businessId`: the response must name that business. The owner
// form has no such check and, once shifts exist, gets the zone read-only
// (`timeZoneLocked`) instead of the admin's warning.
export function RegionForm({ endpoint, namespace, businessId, initialJurisdiction, initialTimeZone, jurisdictions, timeZones, upcomingShifts = 0, timeZoneLocked = false, supportEmail = '' }: {
  endpoint: string;
  namespace: 'AdminRegion' | 'OwnerRegion';
  businessId?: string;
  initialJurisdiction: string;
  initialTimeZone: string;
  jurisdictions: string[];
  timeZones: string[];
  upcomingShifts?: number;
  timeZoneLocked?: boolean;
  /** Filled into OwnerRegion's locked-zone text, which names the support address. */
  supportEmail?: string;
}) {
  const t = useTranslations(namespace);
  const router = useRouter();
  const id = useId();
  const [jurisdiction, setJurisdiction] = useState(initialJurisdiction);
  const [timeZone, setTimeZone] = useState(initialTimeZone);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  // The saved values stay selectable even if this runtime no longer lists them.
  const jurisdictionOptions = jurisdictions.includes(initialJurisdiction) ? jurisdictions : [initialJurisdiction, ...jurisdictions];
  const zoneOptions = timeZones.includes(initialTimeZone) ? timeZones : [initialTimeZone, ...timeZones];
  const zoneChanged = timeZone !== initialTimeZone;

  useEffect(() => {
    if (error || saved) feedback.current?.focus();
  }, [error, saved]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jurisdiction, timeZone }),
      });
      const result = await response.json().catch(() => null);
      if (response.status === 200 && (businessId ? result?.business?.id === businessId : result?.business?.id)) {
        setSaved(true);
        router.refresh();
      } else if (response.status === 400 && result?.error === 'unknown_jurisdiction') {
        setError('unknownJurisdiction');
      } else if (response.status === 400 && result?.error === 'invalid_time_zone') {
        setError('invalidTimeZone');
      } else if (response.status === 409 && result?.error === 'time_zone_locked') {
        setError('timeZoneLocked');
      } else {
        setError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : response.status === 404 ? 'notFound' : response.status === 400 ? 'invalidRequest' : 'unavailable');
      }
    } catch {
      setError('unavailable');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <form method="post" action={endpoint} onSubmit={submit} aria-busy={pending} className="mt-6 space-y-6">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid items-start gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <label htmlFor={`${id}-jurisdiction`} className="block text-sm font-medium">{t('jurisdiction')}</label>
          <select id={`${id}-jurisdiction`} name="jurisdiction" value={jurisdiction} disabled={pending} aria-describedby={`${id}-jurisdiction-help`}
            onChange={(event) => { setJurisdiction(event.target.value); setSaved(false); setError(null); }} className={selectClass}>
            {jurisdictionOptions.map((code) => <option key={code} value={code}>{t('jurisdictionName', { code })}</option>)}
          </select>
          <p id={`${id}-jurisdiction-help`} className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('jurisdictionHelp')}</p>
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-zone`} className="block text-sm font-medium">{t('timeZone')}</label>
          <select id={`${id}-zone`} name="timeZone" value={timeZone} disabled={pending || timeZoneLocked} aria-describedby={`${id}-zone-help${zoneChanged && upcomingShifts > 0 ? ` ${id}-zone-warning` : ''}`}
            onChange={(event) => { setTimeZone(event.target.value); setSaved(false); setError(null); }} className={selectClass}>
            {(timeZoneLocked ? [timeZone] : zoneOptions).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
          <p id={`${id}-zone-help`} className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(timeZoneLocked ? 'timeZoneLocked' : 'timeZoneHelp', { email: supportEmail })}</p>
        </div>
      </div>
      {zoneChanged && upcomingShifts > 0 && (
        <p id={`${id}-zone-warning`} role="alert" className="max-w-prose rounded-md border border-amber-700 px-3 py-2 text-sm leading-6 text-zinc-950 dark:border-amber-300 dark:text-zinc-50">
          <span className="font-medium">{t('warningLabel')}</span> {t('shiftsKeepInstants', { count: upcomingShifts, from: initialTimeZone, to: timeZone })}
        </p>
      )}
      {error && <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>{t(error, { email: supportEmail })}{error === 'unauthorized' && <> <a href="/login" className="inline-flex min-h-11 items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a></>}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('saved')}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(pending ? 'saving' : 'save')}</button>
    </form>
  );
}
