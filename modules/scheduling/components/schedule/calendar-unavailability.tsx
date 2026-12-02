'use client';

import { TimeInput } from '@/components/kit/time-input';

import { useId, useState, type FormEvent } from 'react';
import { useDelayedFeedback } from './use-delayed-feedback';
import { useLocale, useTranslations } from 'next-intl';
import { checkboxClass, checkboxLabelClass, fieldClass, useFormSubmit } from '@/components/kit/form-kit';
import { addDays } from '../../server/schedule-view';
import type { GridShift } from '../../server/grid';
import styles from './calendar-workspace.module.css';

/**
 * Marks a person unavailable from the Schedule grid: the same hard
 * availability exception the person page writes, through its route and its
 * manager scope, for the whole day or a time window on one or more days. It
 * never removes a shift, so the person's shifts on those days are named with
 * a way to open them. `available` is its reverse, Mark available:
 * whole days only, the same run, through the same route.
 */
export function CalendarUnavailability({ employeeId, name, date, available = false, shifts, onBusy, onSaved, onOpenShift, onCancel }: {
  employeeId: string; name: string; date: string; available?: boolean;
  /** The person's shifts in the calendar's loaded periods; those on the chosen days are named. */
  shifts: GridShift[];
  onBusy: (busy: boolean) => void; onSaved: (notice: string) => void;
  onOpenShift: (shift: GridShift) => void; onCancel: () => void;
}) {
  const t = useTranslations('CalendarUnavailability');
  const errors = useTranslations('OwnerAvailability');
  const calendar = useTranslations('ScheduleCalendar');
  const locale = useLocale();
  const id = useId();
  const { pending, error, errorDetail, feedback, send, clear } = useFormSubmit();
  const pendingFeedback = useDelayedFeedback(pending);
  const [allDay, setAllDay] = useState(true);
  const [last, setLast] = useState(date);
  const day = (value: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${value}T12:00Z`));
  const hours = (s: GridShift) => `${s.startTime}–${s.endTime}${s.endsNextDay ? ' +1' : ''}`;
  const planned = available ? [] : shifts.filter((s) => s.date >= date && s.date <= (last || date)).sort((a, b) => a.startsAt - b.startsAt);
  // The refusals only Mark available gives: leave and the person's own weekday stay.
  const code = errorDetail?.error;
  const refusal = code === 'on_leave' ? t('onLeave') : code === 'weekday_cannot' ? t('weekdayCannot', { name }) : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const startTime = allDay || available ? null : String(fields.get('start'));
    const endTime = allDay || available ? null : String(fields.get('end'));
    const days = last === date ? day(date) : `${day(date)} – ${day(last)}`;
    const when = startTime ? `${days}, ${startTime}–${endTime}` : days;
    onBusy(true);
    try {
      await send(`/api/owner/employees/${encodeURIComponent(employeeId)}/availability/exceptions`, available
        ? { markAvailable: true, exceptionDate: date, untilDate: last }
        : { exceptionDate: date, untilDate: last, isAvailable: false, startTime, endTime, kind: 'hard' },
      'availability', () => onSaved(t(available ? 'markedAvailable' : 'marked', { name, when })));
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className={styles.body}>
      <form className={styles.assignmentForm} aria-busy={pending} onSubmit={save}>
        {available ? <p className="text-[var(--muted)]">{t('availableHelp', { name })}</p> : <label className={checkboxLabelClass}>
          <input type="checkbox" className={checkboxClass} checked={allDay} disabled={pending}
            onChange={(event) => { setAllDay(event.target.checked); clear(); }} />
          {t('allDay')}
        </label>}
        {!allDay && !available && <>
          <div className="flex gap-3">
            <label className="min-w-0 flex-1 text-sm">{calendar('start')}<TimeInput className={`${fieldClass} font-mono`} required name="start" defaultValue="09:00" disabled={pending} /></label>
            <label className="min-w-0 flex-1 text-sm">{calendar('end')}<TimeInput className={`${fieldClass} font-mono`} required name="end" defaultValue="17:00" disabled={pending} /></label>
          </div>
          <p className="text-xs text-[var(--muted)]">{calendar('overnight')}</p>
        </>}
        <label className="block text-sm">{t('lastDay')}
          <input type="date" required min={date} max={addDays(date, 365)} value={last} disabled={pending}
            aria-describedby={`${id}-last`} className={`${fieldClass} font-mono`}
            onChange={(event) => { setLast(event.target.value); clear(); }} />
        </label>
        <p id={`${id}-last`} className="text-xs text-[var(--muted)]">{t('lastDayHelp')}</p>
        {planned.length > 0 && <section aria-labelledby={`${id}-planned`}>
          <h3 id={`${id}-planned`}>{t('planned', { count: planned.length })}</h3>
          <p className="text-[var(--muted)]">{t('plannedHelp', { name, count: planned.length })}</p>
          <ul className={styles.positions}>{planned.map((s) => (
            <li key={s.id}>
              <div><strong>{day(s.date)} · {hours(s)}</strong><span className="mt-1 block text-xs text-[var(--muted)]">{s.roleName}</span></div>
              <button type="button" disabled={pending} aria-label={t('openShiftLabel', { date: day(s.date), time: hours(s) })}
                onClick={() => onOpenShift(s)}>{t('openShift')}</button>
            </li>
          ))}</ul>
        </section>}
        {error && <p ref={feedback} tabIndex={-1} role="alert" className={styles.error}>{refusal ?? errors(error)}</p>}
        <div className={styles.actions}>
          <button type="button" disabled={pending} onClick={onCancel}>{calendar('cancel')}</button>
          <button type="submit" data-primary-action className={styles.primary} disabled={pending}>
            {pendingFeedback ? calendar('saving') : t(available ? 'markAvailable' : 'markUnavailable')}
          </button>
        </div>
      </form>
    </div>
  );
}
