'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Play, Stop } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, fieldClass, helpClass, labelClass, selectClass } from '../../../../components/kit/form-kit';
import { timeFormat } from '../../../../lib/i18n/dates';
import type { TimeEntryView } from '../../server/clock';
import { MotionSurface, useDelayedPending } from '../motion';

/**
 * `router.refresh` gives no callback, so a stuck refresh (vercel/next.js#86151:
 * the RSC payload arrives but the transition never applies it) would otherwise
 * hang "Saving…" forever. This is only how long the fallback prompt waits — the
 * mutation itself already succeeded before either call site starts the timer.
 */
const REFRESH_TIMEOUT_MS = 5000;

/** Shift labels are formatted on the server, where the tenant's zone is known. */
export type ClockShiftOption = { id: string; label: string };

/**
 * Every refusal the clock can answer with, as a message key. The generic
 * mapper in `form-kit` collapses all of them into "unavailable", and "you are
 * already clocked in" is precisely the sentence this screen exists to say.
 */
const errors: Record<string, string> = {
  attendance_disabled: 'attendanceDisabled',
  clock_in_disabled: 'clockInDisabled',
  subscription_required: 'subscriptionRequired',
  already_clocked_in: 'alreadyClockedIn',
  not_clocked_in: 'notClockedIn',
  shift_not_mine: 'shiftNotMine',
  shift_not_now: 'shiftNotNow',
  unknown_location: 'unknownLocation',
  unauthorized: 'unauthorized',
  forbidden: 'forbidden',
};

/**
 * The only browser state on the attendance screen: one button, and the little
 * the server cannot decide for the employee. The header, the shift list and
 * every formatted time around it stay server-rendered, and `router.refresh`
 * is what redraws them once the entry is written; only the `status` line
 * takes the written time from the response first.
 *
 * `shifts` are only the ones that can be started now (inside their clock-in
 * window), never merely today's: a shift later today must not capture an
 * unscheduled clock-in. One needs no question asked — it is bound and the
 * button reads "Clock in". Several offer a radio list, none offers unscheduled
 * work, and a location is asked for only when the employee works at more than one.
 */
export function ClockButton({ clockedIn, shifts, locations, timeZone, clockInLabel, status }: {
  clockedIn: boolean;
  shifts: ClockShiftOption[];
  locations: { id: string; name: string }[];
  timeZone: string;
  clockInLabel?: string;
  /** The server's line for where the clock stands, shown above the button. */
  status?: string;
}) {
  const t = useTranslations('EmployeeAttendance');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const [sending, setSending] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shiftId, setShiftId] = useState(shifts[0]?.id ?? '');
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [note, setNote] = useState('');
  // The note is optional and rare, so it waits behind "Add a note" (§3.11).
  const [noting, setNoting] = useState(false);
  // An unscheduled entry has no shift row to stay visible under once the
  // refresh below lands, so this is the only trace its clock-out leaves. It
  // stays until the next submit clears it: no time limit (WCAG 2.2.1).
  const [closedUnscheduled, setClosedUnscheduled] = useState<{ start: string; end: string } | null>(null);
  // The entry the write just recorded, from its own response, so `status`
  // shows its time at once rather than when the refresh lands; that refresh
  // brings the same line from the server, and clears this.
  const [recorded, setRecorded] = useState<TimeEntryView | null>(null);
  const noteField = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const priorClockedIn = useRef(clockedIn);
  const needsLocation = !clockedIn && shifts.length === 0 && locations.length > 1;
  const pending = sending;
  const showPending = useDelayedPending(pending);
  const time = timeFormat(locale, timeZone);

  const clearRefreshTimer = () => {
    if (refreshTimer.current) { clearTimeout(refreshTimer.current); refreshTimer.current = null; }
  };

  useEffect(() => {
    if (!pending && error) feedback.current?.focus();
  }, [error, pending]);

  useEffect(() => {
    if (noting) noteField.current?.focus();
  }, [noting]);

  // `clockedIn` only flips once the server has re-rendered with the write's
  // result, so it is the one signal `router.refresh` actually landed.
  useEffect(() => {
    if (priorClockedIn.current === clockedIn) return;
    priorClockedIn.current = clockedIn;
    clearRefreshTimer();
    setSending(false);
    setStuck(false);
    setRecorded(null);
  }, [clockedIn]);

  useEffect(() => () => clearRefreshTimer(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setSending(true);
    setError(null);
    setStuck(false);
    setClosedUnscheduled(null);
    setRecorded(null);
    try {
      const response = await fetch(
        clockedIn ? '/api/employee/attendance/clock-out' : '/api/employee/attendance',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(clockedIn
            ? { note: note || null }
            : { shiftId: shiftId || null, locationId: shiftId ? null : locationId || null, note: note || null }),
        },
      );
      const result = await response.json().catch(() => null) as { error?: string; entry?: TimeEntryView } | null;
      if (!response.ok) {
        setError(errors[String(result?.error)] ?? 'unavailable');
        setSending(false);
        return;
      }
      const justClosedShift = result?.entry?.shiftId;
      if (clockedIn && justClosedShift && shifts.some(shift => shift.id === justClosedShift)) setShiftId(justClosedShift);
      setNote('');
      setNoting(false);
      setRecorded(result?.entry ?? null);
      if (clockedIn && result?.entry?.shiftId === null && result.entry.clockedOutAt) {
        setClosedUnscheduled({ start: result.entry.clockedInAt, end: result.entry.clockedOutAt });
      }
      // The write already happened; this only redraws the page with it, so a
      // stuck refresh below never means retrying or duplicating the mutation.
      router.refresh();
      clearRefreshTimer();
      refreshTimer.current = setTimeout(() => setStuck(true), REFRESH_TIMEOUT_MS);
    } catch {
      setError('unavailable');
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>

      {status !== undefined && (
        <p role="status" className="text-base font-medium">
          {!recorded ? status : recorded.clockedOutAt
            ? t('clockedRange', { start: time.format(new Date(recorded.clockedInAt)), end: time.format(new Date(recorded.clockedOutAt)) })
            : t('activeSince', { time: time.format(new Date(recorded.clockedInAt)), location: recorded.locationName })}
        </p>
      )}

      {closedUnscheduled && (
        <p role="status" className="text-sm leading-6 text-zinc-700 dark:text-zinc-300">
          {t('unscheduledRecorded', {
            start: time.format(new Date(closedUnscheduled.start)),
            end: time.format(new Date(closedUnscheduled.end)),
          })}
        </p>
      )}

      {!clockedIn && shifts.length > 1 && (
        <MotionSurface><fieldset className="space-y-3">
          <legend className={labelClass}>{t('whichShift')}</legend>
          {shifts.map((shift) => (
            <label key={shift.id} className="flex min-h-11 touch-manipulation items-center gap-3 text-base">
              <input
                type="radio"
                name={`${id}-shift`}
                value={shift.id}
                checked={shiftId === shift.id}
                disabled={pending}
                onChange={() => { setShiftId(shift.id); setError(null); }}
                className="size-5 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
              />
              <span className="tabular-nums">{shift.label}</span>
            </label>
          ))}
        </fieldset></MotionSurface>
      )}

      {!clockedIn && shifts.length === 0 && (
        <MotionSurface><p className="text-sm leading-6">
          <span className="font-medium">{t('unscheduled')}</span>{' '}
          <span className={helpClass}>{t('unscheduledHelp')}</span>
        </p></MotionSurface>
      )}

      {needsLocation && (
        <MotionSurface><div className="max-w-md space-y-2">
          <label htmlFor={`${id}-location`} className={labelClass}>{t('location')}</label>
          <select
            id={`${id}-location`}
            required
            disabled={pending}
            value={locationId}
            onChange={(event) => { setLocationId(event.target.value); setError(null); }}
            className={selectClass}
          >
            {locations.map((location) => (
              <option key={location.id} value={location.id}>{location.name}</option>
            ))}
          </select>
        </div></MotionSurface>
      )}

      {noting && (
        <MotionSurface><div className="max-w-md space-y-2">
          <label htmlFor={`${id}-note`} className={labelClass}>{t('note')}</label>
          <input
            ref={noteField}
            id={`${id}-note`}
            type="text"
            maxLength={500}
            disabled={pending}
            value={note}
            aria-describedby={`${id}-note-help`}
            onChange={(event) => { setNote(event.target.value); setError(null); }}
            className={fieldClass}
          />
          <p id={`${id}-note-help`} className={helpClass}>{t('noteHelp')}</p>
        </div></MotionSurface>
      )}

      {error && (
        <MotionSurface key={error}><p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p></MotionSurface>
      )}
      <p role="status" className="sr-only">{!stuck && pending ? t('saving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className={`${buttonClass} inline-flex items-center justify-center gap-2 [-webkit-tap-highlight-color:transparent]`}>
        {clockedIn ? <Stop size={18} {...icon} /> : <Play size={18} {...icon} />}
        <span>{showPending ? t('saving') : clockedIn ? t('clockOut') : (clockInLabel ?? t('clockIn'))}</span>
      </button>
      {stuck && (
        <MotionSurface><p role="status" className="text-sm leading-6 text-zinc-700 dark:text-zinc-300">
          {t('refreshStuck')}{' '}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md underline decoration-accent underline-offset-4 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          >
            {t('reload')}
          </button>
        </p></MotionSurface>
      )}
      {!noting && (
        <MotionSurface><button
          type="button"
          onClick={() => setNoting(true)}
          className="flex min-h-11 w-fit touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
        >
          {t('addNote')}
        </button></MotionSurface>
      )}
    </form>
  );
}
