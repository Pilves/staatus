'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Airplane, Briefcase, LockSimple, X } from '@phosphor-icons/react';
import type { DayOffShift, DaysOff as DaysOffData } from '@/modules/scheduling/server/employee-days-off';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import { addDays } from '@/lib/dates';
import { ShiftOfferNote, useShiftOffers } from './shift-offer';

const monthOf = (date: string) => date.slice(0, 7);
const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
/** ISO weekday, 1 = Monday … 7 = Sunday. */
const weekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

type Kind = 'free' | 'mine' | 'leave' | 'owner' | 'shift' | 'past' | 'later';
// Status is never colour alone: every fixed or chosen day carries a glyph.
const icons: Partial<Record<Kind, typeof X>> = { mine: X, leave: Airplane, owner: LockSimple, shift: Briefcase };
type Toast = { date: string; set: boolean; key: number };

/**
 * The employee's days off as one month at a time (§3.8 "Days off", ADR 0019).
 * One tap sets a day, another clears it, each saved on its own with an undo
 * toast. Days that cannot change — past, beyond the horizon, leave, the
 * owner's, a published shift — stay focusable and say why on tap or focus.
 * One tab stop for the month; arrows, Home/End and PageUp/PageDown move.
 */
export function DaysOff({ data, locale }: { data: DaysOffData; locale: string }) {
  const t = useTranslations('EmployeeDaysOff');
  const router = useRouter();
  const [mine, setMine] = useState(() => new Set(data.daysOff.filter((d) => d.source === 'me').map((d) => d.date)));
  // Owner and leave days come from the load, and from a refusal: the manager
  // may have marked the day since, and the refusal is the authority then.
  const [fixed, setFixed] = useState(() => new Map<string, Kind>(data.daysOff.flatMap((d) => (d.source === 'me' ? [] : [[d.date, d.source] as const]))));
  const [shifts, setShifts] = useState(() => new Map(data.shiftDays.map((d) => [d.date, d.shift] as const)));
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  // With under a week of the month left, the grid would be one short row:
  // open on the next month instead, with the arrow back still there.
  const [month, setMonth] = useState(() => {
    const next = addMonths(monthOf(data.today), 1);
    return next <= monthOf(data.lastDay) && addDays(data.today, 6) >= `${next}-01` ? next : monthOf(data.today);
  });
  const [focus, setFocus] = useState(data.today);
  const [note, setNote] = useState<{ date: string; kind: Kind; error?: boolean } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const offers = useShiftOffers();
  const moved = useRef(false);
  const toasts = useRef(0);
  const grid = useRef<HTMLDivElement>(null);

  const firstMonth = monthOf(data.today);
  const lastMonth = monthOf(data.lastDay);
  const firstDate = addDays(data.today, 1 - weekday(data.today));
  const lastDate = addDays(`${addMonths(lastMonth, 1)}-01`, -1);

  const dateLong = dayFormat(locale, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  const dateShort = dayFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'long' });
  const monthName = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const weekdayName = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'narrow' });
  const time = timeFormat(locale, data.timeZone);
  const utc = (date: string) => new Date(`${date}T00:00:00Z`);

  const kindOf = (date: string): Kind => {
    if (date < data.today) return 'past';
    if (date > data.lastDay) return 'later';
    const source = fixed.get(date);
    if (source) return source;
    if (shifts.has(date)) return 'shift';
    return mine.has(date) ? 'mine' : 'free';
  };

  // Toasts leave on their own; tapping the day again undoes just as well.
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((current) => (current?.key === toast.key ? null : current)), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Focus follows the keyboard only, never a tap or a render.
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-date="${focus}"]`)?.focus();
  }, [focus, month]);

  async function toggle(date: string) {
    if (pending.has(date)) return;
    const set = !mine.has(date);
    const flip = (on: boolean) => setMine((current) => {
      const next = new Set(current);
      if (on) next.add(date); else next.delete(date);
      return next;
    });
    flip(set);
    setPending((current) => new Set(current).add(date));
    setNote(null);
    try {
      const response = await fetch(
        set ? '/api/employee/me/availability-exceptions' : `/api/employee/me/availability-exceptions?date=${date}`,
        set
          ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date }) }
          : { method: 'DELETE', credentials: 'same-origin' },
      );
      if (response.ok || (!set && response.status === 404)) {
        setToast({ date, set, key: ++toasts.current });
        // Pages the nav cached before this write must not show the old value.
        router.refresh();
        return;
      }
      flip(!set);
      const body = await response.json().catch(() => null) as { error?: string; shift?: DayOffShift } | null;
      if (body?.error === 'on_shift' && body.shift) {
        const shift = body.shift;
        setShifts((current) => new Map(current).set(date, shift));
        setNote({ date, kind: 'shift' });
      } else if (body?.error === 'on_leave' || body?.error === 'already_set') {
        const kind: Kind = body.error === 'on_leave' ? 'leave' : 'owner';
        setFixed((current) => new Map(current).set(date, kind));
        setNote({ date, kind });
      } else if (body?.error === 'out_of_range') {
        setNote({ date, kind: date < data.today ? 'past' : 'later' });
      } else {
        setNote({ date, kind: set ? 'free' : 'mine', error: true });
      }
    } catch {
      flip(!set);
      setNote({ date, kind: set ? 'free' : 'mine', error: true });
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(date);
        return next;
      });
    }
  }

  function move(date: string) {
    const clamped = date < firstDate ? firstDate : date > lastDate ? lastDate : date;
    moved.current = true;
    setFocus(clamped);
    setMonth(monthOf(clamped));
    const kind = kindOf(clamped);
    setNote(kind === 'free' || kind === 'mine' ? null : { date: clamped, kind });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key in steps) move(addDays(focus, steps[event.key]));
    else if (event.key === 'Home') move(addDays(focus, 1 - weekday(focus)));
    else if (event.key === 'End') move(addDays(focus, 7 - weekday(focus)));
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      const target = addMonths(monthOf(focus), event.key === 'PageUp' ? -1 : 1);
      const day = Math.min(Number(focus.slice(8)), Number(addDays(`${addMonths(target, 1)}-01`, -1).slice(8)));
      move(`${target}-${String(day).padStart(2, '0')}`);
    } else return;
    event.preventDefault();
  }

  const reason = (date: string, kind: Kind, error?: boolean) => {
    const day = dateShort.format(utc(date));
    if (error) return t('error', { day });
    if (kind === 'shift') {
      const shift = shifts.get(date);
      return shift ? t('reasonShift', {
        day, start: time.format(new Date(shift.startsAt)), end: time.format(new Date(shift.endsAt)), place: shift.locationName,
      }) : null;
    }
    return kind === 'free' || kind === 'mine' ? null : t(`reason_${kind}`, { day });
  };

  // The visible month, Monday first; blanks pad the first and last week.
  // Weeks that are wholly past are left out: nothing in them can change.
  const first = `${month}-01`;
  const start = month === firstMonth ? addDays(data.today, 1 - weekday(data.today)) : first;
  const from = start > first ? start : first;
  const days: (string | null)[] = Array.from({ length: weekday(from) - 1 }, () => null);
  for (let d = from; monthOf(d) === month; d = addDays(d, 1)) days.push(d);
  const tabTarget = monthOf(focus) === month ? focus : (days.find((d) => d !== null && d >= data.today) ?? first);
  const mondays = Array.from({ length: 7 }, (_, i) => weekdayName.format(utc(addDays('2026-01-05', i))));

  const navClass = 'inline-flex size-11 touch-manipulation items-center justify-center rounded-md text-lg [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-30';
  const noteShift = note?.kind === 'shift' ? shifts.get(note.date) : undefined;

  return (
    <div className="mt-6 max-w-sm">
      <div className="flex items-center justify-between">
        <button type="button" className={navClass} disabled={month <= firstMonth}
          aria-label={t('previousMonth')} onClick={() => setMonth(addMonths(month, -1))}>‹</button>
        <h3 aria-live="polite" className="text-base font-medium">{monthName.format(utc(first))}</h3>
        <button type="button" className={navClass} disabled={month >= lastMonth}
          aria-label={t('nextMonth')} onClick={() => setMonth(addMonths(month, 1))}>›</button>
      </div>

      <div aria-hidden className="mt-2 grid grid-cols-7 gap-1 text-center text-xs text-zinc-600 dark:text-zinc-400">
        {mondays.map((name, i) => <span key={i}>{name}</span>)}
      </div>
      <div ref={grid} role="group" aria-label={t('gridLabel', { month: monthName.format(utc(first)) })}
        onKeyDown={onKeyDown} className="mt-1 grid grid-cols-7 gap-1">
        {days.map((date, i) => {
          if (date === null) return <span key={`blank-${i}`} />;
          const kind = kindOf(date);
          const toggleable = kind === 'free' || kind === 'mine';
          const Icon = icons[kind];
          return (
            <button
              key={date}
              type="button"
              data-date={date}
              tabIndex={date === tabTarget ? 0 : -1}
              aria-pressed={toggleable ? kind === 'mine' : undefined}
              aria-disabled={toggleable ? undefined : true}
              aria-busy={pending.has(date) || undefined}
              aria-label={`${dateLong.format(utc(date))}, ${t(`state_${kind}`)}`}
              onFocus={() => { setFocus(date); if (!toggleable) setNote({ date, kind }); }}
              onClick={() => (toggleable ? void toggle(date) : setNote({ date, kind }))}
              className={`group relative flex size-11 touch-manipulation flex-col items-center justify-center font-mono text-sm tabular-nums transition-colors duration-150 ease-out select-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-95 ${
                kind === 'mine' ? 'rounded-full bg-accent text-[var(--on-accent)]'
                  : 'rounded-md'
              } ${
                kind === 'mine' ? ''
                  : kind === 'free' ? 'border border-zinc-300 hover:border-zinc-500 dark:border-zinc-700 dark:hover:border-zinc-400'
                    : kind === 'past' || kind === 'later' ? 'text-zinc-400 dark:text-zinc-600'
                      : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
              } ${date === data.today ? 'underline decoration-2 underline-offset-4' : ''}`}
            >
              {Number(date.slice(8))}
              {/* The marked day is the accent circle; its × is the clear affordance, shown to a pointer that can hover or to the keyboard. */}
              {Icon && <Icon aria-hidden size={10} weight="bold" className={kind === 'mine' ? 'absolute -top-1 -right-1 rounded-full bg-zinc-50 p-0.5 text-zinc-950 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 dark:bg-zinc-950 dark:text-zinc-50' : undefined} />}
            </button>
          );
        })}
      </div>

      <p role="status" className="mt-3 min-h-12 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
        {note && (noteShift
          ? <ShiftOfferNote key={noteShift.id} shiftId={noteShift.id} offers={offers}>{reason(note.date, note.kind)}</ShiftOfferNote>
          : reason(note.date, note.kind, note.error))}
      </p>

      <div
        role="status"
        className={`fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-sm items-center justify-between gap-3 rounded-md bg-zinc-900 py-1 pr-1 pl-4 text-sm text-zinc-50 shadow-lg transition-[opacity,transform] duration-200 ease-out sm:bottom-6 dark:bg-zinc-100 dark:text-zinc-950 ${
          toast ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0'}`}
      >
        {toast && (
          <>
            <span>{t(toast.set ? 'toastSet' : 'toastCleared', { day: dateShort.format(utc(toast.date)) })}</span>
            <button type="button" onClick={() => { setToast(null); void toggle(toast.date); }}
              className="min-h-11 touch-manipulation rounded-md px-3 font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
              {t('undo')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
