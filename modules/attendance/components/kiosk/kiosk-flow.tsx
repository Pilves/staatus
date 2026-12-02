'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Backspace } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { timeFormat } from '../../../../lib/i18n/dates';
import type { TimeEntryView } from '../../server/clock';
import type { KioskPerson, KioskState } from '../../server/kiosk';
import { MotionSurface, useDelayedPending } from '../motion';

/** Name → PIN → one button → confirmation, then back to the names (§3b.6). */
type Step =
  | { kind: 'pick' }
  | { kind: 'pin'; person: KioskPerson }
  | { kind: 'action'; person: KioskPerson; open: TimeEntryView | null }
  | { kind: 'done'; action: 'in' | 'out'; entry: TimeEntryView };

/** The confirmation stays this long, then the next person gets the names. */
const DONE_MS = 5000;
/** A PIN or button screen left alone goes back too, so nobody clocks in as the person before them. */
const IDLE_MS = 30_000;
const PIN_MAX = 6;
const PIN_MIN = 4;

const errors: Record<string, string> = {
  wrong_pin: 'wrongPin',
  pin_locked: 'pinLocked',
  already_clocked_in: 'alreadyClockedIn',
  not_clocked_in: 'notClockedIn',
  unknown_location: 'unknownLocation',
  attendance_disabled: 'moduleOff',
  subscription_required: 'subscriptionRequired',
  revoked: 'disconnected',
};

const tileClass = 'flex min-h-20 touch-manipulation select-none items-center justify-center rounded-md border border-zinc-500 px-3 py-4 text-center text-xl font-medium leading-7 [overflow-wrap:anywhere] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px [-webkit-tap-highlight-color:transparent]';
const keyClass = 'flex min-h-16 touch-manipulation select-none items-center justify-center rounded-md border border-zinc-500 font-mono text-2xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:opacity-60 [-webkit-tap-highlight-color:transparent]';
const primaryClass = 'min-h-20 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-2xl font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait [-webkit-tap-highlight-color:transparent]';
const quietClass = 'inline-flex min-h-12 touch-manipulation items-center rounded-md px-2 text-lg underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-60 [-webkit-tap-highlight-color:transparent]';

/**
 * The kiosk's one client leaf. The keypad is drawn here so the tablet never
 * has to raise its own keyboard; the PIN lives in this component's state only
 * for the seconds between its entry and the tap, and travels with the tap
 * because the server keeps nothing between the two calls.
 */
export function KioskFlow({ employees, locationName, timeZone }: {
  employees: KioskPerson[];
  locationName: string;
  timeZone: string;
}) {
  const t = useTranslations('Kiosk');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const [step, setStep] = useState<Step>({ kind: 'pick' });
  const [pin, setPin] = useState('');
  const [sending, setSending] = useState(false);
  const showPending = useDelayedPending(sending);
  const [error, setError] = useState<string | null>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const stage = useRef<HTMLElement>(null);
  const heading = useRef<HTMLElement>(null);
  const stageOwnedFocus = useRef(false);
  // Counts requests; a reset bumps it, so a verify that resolves after the
  // idle timer sent the screen back to the names is thrown away instead of
  // putting the previous person's clock screen in front of the next one.
  const request = useRef(0);
  const time = timeFormat(locale, timeZone);
  const clock = (iso: string) => time.format(new Date(iso));

  useEffect(() => {
    const track = (event: Event) => {
      if (event.type === 'focusin' && event.target === document.body) return;
      stageOwnedFocus.current = Boolean(stage.current?.contains(event.target as Node));
    };
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('focusin', track, true);
    return () => { document.removeEventListener('pointerdown', track, true); document.removeEventListener('focusin', track, true); };
  }, []);

  const ownsFocus = () => document.hasFocus() && Boolean(stage.current?.contains(document.activeElement) || (stageOwnedFocus.current && document.activeElement === document.body));

  function reset(focus = false) {
    request.current += 1;
    flushSync(() => setStep({ kind: 'pick' }));
    if (focus) heading.current?.focus();
    setPin('');
    setError(null);
    setSending(false);
    // The roster is server-rendered; a device that is never reloaded still
    // learns about a new colleague the next time it shows the names.
    router.refresh();
  }

  // Whatever the screen, it returns to the names on its own: quickly after a
  // confirmation, after a longer pause when someone walked away mid-way.
  useEffect(() => {
    if (step.kind === 'pick') return;
    const timer = setTimeout(() => reset(ownsFocus()), step.kind === 'done' ? DONE_MS : IDLE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart the idle timer on every keypress too
  }, [step, pin]);

  useEffect(() => {
    if (error && ownsFocus()) feedback.current?.focus();
  }, [error]);

  async function post<T>(path: string, body: unknown): Promise<T | null> {
    const mine = request.current;
    setSending(true);
    setError(null);
    try {
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null) as (T & { error?: string }) | null;
      if (mine !== request.current) return null;
      if (!response.ok || !result) {
        setError(errors[String(result?.error)] ?? 'unavailable');
        return null;
      }
      return result;
    } catch {
      if (mine === request.current) setError('unavailable');
      return null;
    } finally {
      if (mine === request.current) setSending(false);
    }
  }

  async function verify() {
    if (step.kind !== 'pin' || sending || pin.length < PIN_MIN) return;
    const state = await post<KioskState>('/api/kiosk/verify', { employeeId: step.person.id, pin });
    if (!state) { setPin(''); return; }
    const focus = ownsFocus();
    flushSync(() => setStep({ kind: 'action', person: step.person, open: state.open }));
    if (focus) heading.current?.focus();
  }

  async function clockNow() {
    if (step.kind !== 'action' || sending) return;
    const action = step.open ? 'out' : 'in';
    const result = await post<{ entry: TimeEntryView }>('/api/kiosk/clock', { employeeId: step.person.id, pin, action });
    if (!result) return;
    setPin('');
    const focus = ownsFocus();
    flushSync(() => setStep({ kind: 'done', action, entry: result.entry }));
    if (focus) heading.current?.focus();
  }

  const feedbackLine = error && (
    <MotionSurface key={error}><p ref={feedback} tabIndex={-1} role="alert" className="text-lg leading-7 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p></MotionSurface>
  );

  if (step.kind === 'pick') {
    return (
      <MotionSurface key="pick"><section ref={stage} aria-labelledby={`${id}-pick`}>
        <noscript><p className="text-lg leading-7">{t('javascriptRequired')}</p></noscript>
        <h2 ref={element => { heading.current = element; }} tabIndex={-1} id={`${id}-pick`} className="text-2xl font-medium">{t('pickTitle')}</h2>
        <ul aria-label={t('peopleLabel', { location: locationName })} className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {employees.map((person) => (
            <li key={person.id}>
              <button type="button" onClick={() => { setError(null); flushSync(() => setStep({ kind: 'pin', person })); heading.current?.focus(); }} className={`${tileClass} w-full`}>
                {person.label}
              </button>
            </li>
          ))}
        </ul>
      </section></MotionSurface>
    );
  }

  if (step.kind === 'pin') {
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    const press = (digit: string) => { setError(null); setPin((current) => (current.length < PIN_MAX ? current + digit : current)); };
    return (
      <MotionSurface key="pin"><section ref={stage} aria-labelledby={`${id}-pin`} className="mx-auto max-w-sm">
        <h2 ref={element => { heading.current = element; }} tabIndex={-1} id={`${id}-pin`} className="text-2xl font-medium [overflow-wrap:anywhere]">{t('pinTitle', { name: step.person.label })}</h2>
        <p className="mt-2 text-lg leading-7 text-zinc-600 dark:text-zinc-400">{t('pinHelp')}</p>
        <p role="status" aria-label={t('pinLabel', { count: pin.length })} className="mt-6 flex min-h-12 items-center justify-center gap-3 font-mono text-3xl">
          {Array.from({ length: PIN_MAX }, (_, index) => (
            <span key={index} aria-hidden className={index < pin.length ? '' : 'text-zinc-400 dark:text-zinc-600'}>{index < pin.length ? '●' : '○'}</span>
          ))}
        </p>
        <div className="mt-4 min-h-8">{feedbackLine}</div>
        <div role="group" aria-label={t('keypadLabel')} className="grid grid-cols-3 gap-3">
          {keys.map((digit) => (
            <button key={digit} type="button" disabled={sending} onClick={() => press(digit)} className={keyClass}>{digit}</button>
          ))}
          <button type="button" disabled={sending || pin.length === 0} aria-label={t('backspace')} onClick={() => setPin((current) => current.slice(0, -1))} className={keyClass}>
            <Backspace size={28} {...icon} />
          </button>
          <button type="button" disabled={sending} onClick={() => press('0')} className={keyClass}>0</button>
          <button type="button" disabled={sending || pin.length < PIN_MIN} onClick={verify} className={`${keyClass} bg-accent font-sans text-lg font-medium text-[var(--on-accent)] border-transparent`}>
            {t(showPending ? 'saving' : 'next')}
          </button>
        </div>
        <p role="status" className="sr-only">{sending ? t('saving') : ''}</p>
        <button type="button" disabled={sending} onClick={() => reset(true)} className={`${quietClass} mt-6`}>{t('notYou')}</button>
      </section></MotionSurface>
    );
  }

  if (step.kind === 'action') {
    return (
      <MotionSurface key="action"><section ref={stage} aria-labelledby={`${id}-action`} className="mx-auto max-w-md">
        <h2 ref={element => { heading.current = element; }} tabIndex={-1} id={`${id}-action`} className="text-2xl font-medium [overflow-wrap:anywhere]">{step.person.label}</h2>
        <p className="mt-3 border-l-2 border-accent py-1 pl-5 text-xl font-medium">
          {step.open ? t('activeSince', { time: clock(step.open.clockedInAt), location: step.open.locationName }) : t('idle')}
        </p>
        <div className="mt-6 min-h-8">{feedbackLine}</div>
        <button type="button" disabled={sending} onClick={clockNow} className={primaryClass}>
          {t(showPending ? 'saving' : step.open ? 'clockOut' : 'clockIn')}
        </button>
        <p role="status" className="sr-only">{sending ? t('saving') : ''}</p>
        <button type="button" disabled={sending} onClick={() => reset(true)} className={`${quietClass} mt-6`}>{t('cancel')}</button>
      </section></MotionSurface>
    );
  }

  const stamp = step.action === 'in' ? step.entry.clockedInAt : step.entry.clockedOutAt ?? step.entry.clockedInAt;
  return (
    <MotionSurface key="done"><section ref={stage} aria-labelledby={`${id}-done`} className="mx-auto max-w-md">
      <p ref={element => { heading.current = element; }} tabIndex={-1} id={`${id}-done`} role="status" className="text-3xl font-medium">
        {t(step.action === 'in' ? 'clockedInAt' : 'clockedOutAt', { time: clock(stamp) })}
      </p>
      <p className="mt-3 text-lg leading-7 text-zinc-600 dark:text-zinc-400">{t('autoReturn')}</p>
      <button type="button" onClick={() => reset(true)} className={`${primaryClass} mt-8`}>{t('continue')}</button>
    </section></MotionSurface>
  );
}
