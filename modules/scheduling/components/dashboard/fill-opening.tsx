'use client';

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { CalendarBlank } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import type { ShiftPrecheck } from '../../server/precheck-read';
import { continuesFilling, type FilledOpening } from './coverage-day-view';
import { dayFormat } from '@/lib/i18n/dates';
import styles from './fill-opening.module.css';

const action = `${styles.action} inline-flex min-h-11 items-center rounded-md text-sm font-medium text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:cursor-not-allowed aria-busy:cursor-wait`;
const primary = 'inline-flex min-h-11 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-[var(--on-accent)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const noSubscription = () => () => {};

/** Preserve the native POST and selected date, including without JavaScript. */
export function PublishedPlan({ periodId, date }: { periodId: string; date: string }) {
  const t = useTranslations('ManagerDay');
  const ready = useSyncExternalStore(noSubscription, () => true, () => false);
  const confirm = useRef<HTMLDialogElement>(null);
  const id = useId();
  const form = <form method="post" action={`/api/owner/periods/${periodId}/versions`}><input type="hidden" name="date" value={date} /><button type="submit" className={action}>{t('planDraft')}</button></form>;
  return <>
    {ready && <button type="button" aria-haspopup="dialog" className={primary} onClick={() => confirm.current?.showModal()}><CalendarBlank size={18} {...icon} />{t('planShifts')}</button>}
    <dialog ref={confirm} aria-labelledby={id} className={`${styles.confirm} m-auto max-w-md rounded-lg border border-zinc-300 bg-zinc-50 p-5 text-zinc-950 backdrop:bg-zinc-950/40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50`}>
      <p id={id} className="text-base font-medium">{t('publishedHelp')}</p>
      <div className="mt-4 flex flex-wrap gap-3">{form}<button type="button" className={action} autoFocus onClick={() => confirm.current?.close()}>{t('cancel')}</button></div>
    </dialog>
    <noscript><details><summary className={`${primary} cursor-pointer`}><CalendarBlank size={18} {...icon} />{t('planShifts')}</summary><p className="text-sm">{t('publishedHelp')}</p>{form}</details></noscript>
  </>;
}
const feedbackContext = createContext<{
  assigned: (name: string, filled: FilledOpening) => void;
  continues: (row: FilledOpening) => boolean;
}>({ assigned: () => {}, continues: () => false });

/**
 * Keeps completion feedback through the RSC refresh that removes the last gap,
 * and remembers the slot just filled across that refresh: the next open shift
 * only arrives with it, and a published gap comes back as a new draft row.
 */
export function DayFillingPanel({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  const t = useTranslations('ManagerDay');
  const router = useRouter();
  const [feedback, setFeedback] = useState<{ name: string; periodId: string } | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const filled = useRef<FilledOpening | null>(null);
  // Children's effects run first in the commit that ends the refresh, so the
  // matching row has taken its turn; any other refresh must not resume it.
  useEffect(() => { if (!refreshing) filled.current = null; }, [refreshing]);
  const continues = useCallback((row: FilledOpening) => {
    if (!continuesFilling(filled.current, row)) return false;
    filled.current = null;
    return true;
  }, []);
  function assigned(name: string, opening: FilledOpening) {
    setFeedback({ name, periodId: opening.periodId });
    filled.current = opening;
    startRefresh(() => router.refresh());
  }
  return (
    <feedbackContext.Provider value={{ assigned, continues }}>
      {heading}
      <div role="status" aria-live="polite" aria-atomic="true">
        {feedback && <p className="mt-3 rounded-md bg-emerald-50 p-3 text-sm text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
          {t('assigned', { name: feedback.name })}{' '}
          <Link href={`/owner/periods/${feedback.periodId}`} className={action}>{t('reviewPublish')}</Link>
        </p>}
      </div>
      {children}
    </feedbackContext.Provider>
  );
}

/** Only this leaf fetches and writes; calendar selection and context stay in place. */
export function FillOpening({ periodId, shiftId, slot, status }: {
  periodId: string; shiftId: string; slot: string; status: 'draft' | 'published';
}) {
  const t = useTranslations('ManagerDay');
  const locale = useLocale();
  const router = useRouter();
  const { assigned, continues } = useContext(feedbackContext);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [showWorking, setShowWorking] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const candidatePanel = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const confirmId = useId();
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<ShiftPrecheck | null>(null);
  const [target, setTarget] = useState<{ periodId: string; shiftId: string } | null>(null);
  const [all, setAll] = useState(false);

  useLayoutEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      candidatePanel.current?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    if (!pending) return;
    const delay = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-loading-delay'));
    const timer = window.setTimeout(() => setShowWorking(true), Number.isFinite(delay) ? delay : 0);
    return () => window.clearTimeout(timer);
  }, [pending]);

  async function json(url: string, init?: RequestInit) {
    const response = await fetch(url, { cache: 'no-store', ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'unavailable');
    return body;
  }
  function failure(cause: unknown) {
    const code = cause instanceof Error ? cause.message : '';
    setError(['shift_already_filled', 'candidate_unavailable', 'shift_in_past', 'period_not_draft'].includes(code) ? code : 'unavailable');
  }
  async function findPeople() {
    if (busy.current) return;
    busy.current = true; setPending(true); setError(null); setOpen(true); setChecked(null);
    try {
      let next = target ?? { periodId, shiftId };
      if (!target && status === 'published') {
        const result = await json(`/api/owner/periods/${periodId}/versions`, { method: 'POST', body: JSON.stringify({ shiftId }) });
        if (result.period?.status !== 'draft' || !result.shiftId) throw new Error('period_not_draft');
        next = { periodId: result.period.id, shiftId: result.shiftId };
      }
      setTarget(next);
      const result = await json(`/api/owner/periods/${next.periodId}/shifts/${next.shiftId}/precheck`);
      if (!result.precheck?.candidates) throw new Error('unavailable');
      setChecked(result.precheck);
    } catch (cause) { failure(cause); }
    finally { busy.current = false; setPending(false); setShowWorking(false); }
  }
  async function assign(employeeId: string, name: string) {
    if (!target || busy.current) return;
    busy.current = true; setPending(true); setError(null);
    try {
      await json(`/api/owner/periods/${target.periodId}/shifts/${target.shiftId}/assignment`, {
        method: 'POST', body: JSON.stringify({ employeeId, onlyIfOpen: true }),
      });
      setOpen(false); setChecked(null); setTarget(null); setAll(false);
      document.getElementById('coverage-day')?.focus();
      // Announces and refreshes; the slot's next open shift then opens itself.
      assigned(name, { periodId: target.periodId, slot, shiftId: target.shiftId });
    } catch (cause) {
      failure(cause); setChecked(null);
      // Keep the error visible. The explicit refresh button reconciles stale
      // slots, without silently retrying an assignment against another shift.
    } finally { busy.current = false; setPending(false); setShowWorking(false); }
  }
  // The next open shift arrives with the refresh, so the load starts here, once.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a fetch that starts from a finished refresh
    if (continues({ periodId, slot, shiftId })) void findPeople();
    // findPeople reads these props; it is not a trigger of its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continues, periodId, slot, shiftId]);
  const candidates = checked?.candidates ?? [];
  const suitable = candidates.filter((person) => person.reason === null);
  const shown = all ? candidates : suitable.slice(0, 3);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const dates = dayFormat(locale, { day: 'numeric', month: 'short', timeZone: checked?.window?.timeZone ?? 'UTC' });
  const windowLabel = checked?.window && dates.formatRange(new Date(checked.window.start), new Date(Date.parse(checked.window.end) - 1));
  return (
    <div className="mt-1">
      {!open ? <>
        {status === 'published' && <span className="mt-2 inline-flex rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">{t('publishedNotice')}</span>}
        <button ref={openButton} type="button" className={action} aria-expanded={false} aria-haspopup={status === 'published' && !target ? 'dialog' : undefined} onClick={() => {
          if (status === 'published' && !target) confirm.current?.showModal();
          else { focusOnOpen.current = true; void findPeople(); }
        }}>{t('findSomeone')}</button>
      </> : null}
      <div ref={candidatePanel} tabIndex={-1} role="region" aria-label={t('candidates')} className={`${styles.candidates} mt-2 rounded-md border border-zinc-200 p-3 outline-none focus-visible:outline-2 focus-visible:outline-accent dark:border-zinc-700`} data-open={open} inert={!open} aria-hidden={!open} aria-busy={pending}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">{t('candidates')}</p>
          <button type="button" className={action} disabled={pending} aria-busy={pending} onClick={() => { setOpen(false); requestAnimationFrame(() => openButton.current?.focus()); if (status === 'published' && target) router.refresh(); }}>{t('close')}</button>
        </div>
        <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">{t('draftHelp')}</p>
        {pending && showWorking && <p role="status" className="mt-2 text-sm">{t('working')}</p>}
        {error && <div role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
          <p>{t(`error_${error}`)}</p>
          <button className={action} type="button" disabled={pending} aria-busy={pending} onClick={() => { setOpen(false); setTarget(null); router.refresh(); }}>{t('refresh')}</button>
        </div>}
        {checked && <>
          {suitable.length === 0 && <p className="mt-3 text-sm">{t('noCandidates')}</p>}
          {windowLabel && <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-400">{t('hoursWindow', { range: windowLabel })}</p>}
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-700">
            {shown.map((person) => <li key={person.id} className="py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{person.name}</span>
                {person.reason === null && <button className={action} type="button" disabled={pending} aria-busy={pending} onClick={() => assign(person.id, person.name)} aria-label={t('assignName', { name: person.name })}>{t('assignPerson', { name: person.name })}</button>}
              </div>
              {person.reason && <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">{t(`reason_${person.reason}`)}</p>}
              <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">{t('hoursAfter', { hours: number.format(person.hoursAfter) })}</p>
            </li>)}
          </ul>
          {!all && candidates.length > shown.length && <button type="button" className={action} disabled={pending} aria-busy={pending} onClick={() => setAll(true)}>{t('allPeople', { count: candidates.length })}</button>}
          <div><Link href={`/owner/periods/${target?.periodId ?? periodId}?shift=${target?.shiftId ?? shiftId}`} className={action}>{t('openEditor')}</Link></div>
        </>}
      </div>
      {status === 'published' && <dialog ref={confirm} aria-labelledby={confirmId} className={`${styles.confirm} m-auto max-w-md rounded-lg border border-zinc-300 bg-zinc-50 p-5 text-zinc-950 backdrop:bg-zinc-950/40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50`}>
        <p id={confirmId} className="text-base font-medium">{t('publishedHelp')}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" className={action} onClick={() => { confirm.current?.close(); focusOnOpen.current = true; void findPeople(); }}>{t('findSomeone')}</button>
          <button type="button" className={action} onClick={() => confirm.current?.close()}>{t('cancel')}</button>
        </div>
      </dialog>}
    </div>
  );
}
