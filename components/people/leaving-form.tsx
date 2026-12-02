'use client';

import { useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, useFormSubmit } from '@/components/kit/form-kit';
import { formatDay } from '@/lib/i18n/dates';

const known = ['invalidRequest', 'unauthorized', 'forbidden', 'notFound'] as const;

/**
 * Marks a person as left from a date, or brings them back, on their page
 * (ADR 0061). Marking asks first and says what it takes: their draft shifts
 * from that day, which bringing them back does not return. Cancel is the safe
 * focus (the kiosk PIN's pattern).
 */
export function LeavingForm({ employeeId, name, leftOn, hasLeft }: { employeeId: string; name: string; leftOn: string | null; hasLeft: boolean }) {
  const t = useTranslations('PersonLeaving');
  const locale = useLocale();
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const [date, setDate] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<'marked' | 'broughtBack'>('marked');
  const cancel = useRef<HTMLButtonElement>(null);
  const endpoint = `/api/owner/employees/${encodeURIComponent(employeeId)}/left`;
  const problem = error && (known.find((code) => code === error) ?? 'unavailable');

  function save(value: string | null) {
    setDone(value === null ? 'broughtBack' : 'marked');
    void send(endpoint, { leftOn: value }, 'employee', () => { setConfirming(false); setDate(''); });
  }

  return (
    <div className="space-y-3">
      {leftOn
        ? (
          <>
            <p className="text-base leading-7">{t(hasLeft ? 'leftOn' : 'leavesOn', { date: formatDay(locale, leftOn) })}</p>
            <p className={helpClass}>{t('backHelp')}</p>
            <button type="button" disabled={pending} aria-busy={pending} onClick={() => save(null)} className={secondaryButtonClass}>
              {t(pending ? 'saving' : 'bringBack')}
            </button>
          </>
        )
        : (
          <form
            aria-busy={pending}
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!date) return;
              clear();
              setConfirming(true);
              requestAnimationFrame(() => cancel.current?.focus());
            }}
          >
            <p className={helpClass}>{t('help')}</p>
            <div className="max-w-xs space-y-2">
              <label htmlFor={`${id}-date`} className={labelClass}>{t('date')}</label>
              <input id={`${id}-date`} type="date" required disabled={pending || confirming} value={date}
                onChange={(event) => { setDate(event.target.value); clear(); }} className={fieldClass} />
            </div>
            {confirming
              ? (
                <div role="group" aria-labelledby={`${id}-question`} className="space-y-3">
                  <p id={`${id}-question`} className="max-w-prose text-sm leading-6 font-medium">{t('question', { name, date: formatDay(locale, date) })}</p>
                  <div className="flex flex-wrap gap-3">
                    <button type="button" disabled={pending} onClick={() => save(date)} className={secondaryButtonClass}>{t(pending ? 'saving' : 'confirm')}</button>
                    <button ref={cancel} type="button" disabled={pending} onClick={() => setConfirming(false)} className={secondaryButtonClass}>{t('cancel')}</button>
                  </div>
                </div>
              )
              : <button type="submit" disabled={pending} className={buttonClass}>{t('mark')}</button>}
          </form>
        )}
      {problem && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(problem)}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(done)}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
    </div>
  );
}
