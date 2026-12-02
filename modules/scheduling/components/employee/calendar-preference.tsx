'use client';

import { useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { secondaryButtonClass, checkboxClass, fieldClass, helpClass, labelClass, useFormSubmit } from '@/components/kit/form-kit';

type Mode = 'off' | 'own' | 'team';
type Current = {
  privateCalendar?: { calendarId: string | null; status: string };
  mode: Mode;
  email: string | null;
  loginEmail: string | null;
  calendars: { name: string; calendarId: string }[];
};

const modes: readonly Mode[] = ['off', 'own', 'team'];
const alertClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';
const statusClass = 'text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300';
const linkClass = 'inline-flex min-h-11 items-center rounded-sm text-sm font-medium underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent';

/**
 * Google Calendar on Me (§3.5, §3.8): three radios, an address when needed,
 * and an explicit save. The server render carries the
 * saved state, and `useFormSubmit` refreshes it after a save.
 */
export function CalendarPreference({ current }: { current: Current }) {
  const t = useTranslations('EmployeeCalendar');
  const router = useRouter();
  useEffect(() => {
    if (current.mode !== 'own' || current.privateCalendar?.status !== 'pending') return;
    let attempts = 0;
    const timer = setInterval(() => {
      router.refresh();
      if (++attempts >= 20) clearInterval(timer);
    }, 3000);
    return () => clearInterval(timer);
  }, [current.mode, current.privateCalendar?.status, router]);
  const feedbackText = useTranslations('M18Preferences');
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const [choice, setChoice] = useState<Mode>(current.mode);
  const [email, setEmail] = useState(current.email ?? current.loginEmail ?? '');
  const [baseline, setBaseline] = useState({ mode: current.mode, email: current.email });
  const changed = choice !== baseline.mode || (choice !== 'off' && email.trim().toLowerCase() !== baseline.email);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) void send('/api/employee/me/calendar', choice === 'off' ? { mode: choice } : { mode: choice, email }, null,
          () => setBaseline({ mode: choice, email: choice === 'off' ? null : email.trim().toLowerCase() }), 'PUT');
      }}
      aria-busy={pending}
      className="mt-3 w-full space-y-4 text-left"
    >
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>

      <fieldset className="space-y-1">
        <legend className="sr-only">{t('legend')}</legend>
        {modes.map((value) => (
          <label key={value} htmlFor={`${id}-${value}`} className="flex min-h-11 cursor-pointer touch-manipulation items-start gap-3 rounded-md py-2">
            <input
              type="radio"
              id={`${id}-${value}`}
              name={`${id}-mode`}
              value={value}
              checked={choice === value}
              disabled={pending}
              onChange={() => { setChoice(value); clear(); }}
              className={`mt-1 ${checkboxClass}`}
            />
            <span className="min-w-0 space-y-1">
              <span className="block text-base font-medium">{t(value)}</span>
              <span className={`block ${helpClass}`}>{t(`${value}Help`)}</span>
              {value === 'team' && choice === 'team' && <span className={`block ${helpClass}`}>{t('teamPrivacy')}</span>}
            </span>
          </label>
        ))}
      </fieldset>

      {choice !== 'off' && (
        <div className="space-y-2">
          <label htmlFor={`${id}-email`} className={labelClass}>{t('email')}</label>
          <input
            id={`${id}-email`}
            type="email"
            required
            maxLength={320}
            autoComplete="email"
            value={email}
            disabled={pending}
            aria-describedby={`${id}-email-help`}
            onChange={(event) => { setEmail(event.target.value); clear(); }}
            className={fieldClass}
          />
          <p id={`${id}-email-help`} className={helpClass}>{t('emailHelp')}</p>
        </div>
      )}

      {choice === 'own' && current.mode === 'own' && current.privateCalendar && (
        <div className="space-y-2">
          <p role="status" className={helpClass}>{t(`private_${current.privateCalendar.status}` as Parameters<typeof t>[0])}</p>
          {current.privateCalendar.calendarId && current.privateCalendar.status === 'ready' && (
            <a href={`https://calendar.google.com/calendar/render?cid=${encodeURIComponent(current.privateCalendar.calendarId)}`}
              target="_blank" rel="noreferrer noopener" className={linkClass}>{t('openPrivate')} <span className="sr-only">{t('opensNewTab')}</span></a>
          )}
          <button type="button" disabled={pending} className={secondaryButtonClass}
            onClick={() => void send('/api/employee/me/calendar', { mode: 'own', email: baseline.email }, null, undefined, 'PUT')}>{t('refreshPrivate')}</button>
        </div>
      )}

      {choice === 'team' && current.calendars.length === 0 && <p className={helpClass}>{t('notLinked')}</p>}
      {choice === 'team' && current.mode === 'team' && current.calendars.length > 0 && (
        <ul className="space-y-1">
          {current.calendars.map((calendar) => (
            <li key={calendar.calendarId}>
              <a
                href={`https://calendar.google.com/calendar/render?cid=${encodeURIComponent(calendar.calendarId)}`}
                target="_blank"
                rel="noreferrer noopener"
                className={linkClass}
              >
                {t('open', { location: calendar.name })} <span className="sr-only">{t('opensNewTab')}</span>
              </a>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" disabled={pending || !changed} className={secondaryButtonClass}>
          {t(pending ? 'saving' : 'save')}
        </button>
        <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} className={error ? alertClass : statusClass}>
          {pending ? t('saving') : error ? t(error) : saved ? t('saved') : changed ? feedbackText('unsaved') : ''}
        </p>
      </div>
    </form>
  );
}
