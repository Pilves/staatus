'use client';

import { useState } from 'react';
import { useDelayedFeedback } from './use-delayed-feedback';
import { AnimatedDetails } from './animated-details';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { TimeInput } from '@/components/kit/time-input';
import { buttonClass, fieldClass } from '@/components/kit/form-kit';
import type { CalendarData } from '../../server/calendar-read';

type Need = NonNullable<CalendarData['needs']>[number];
type Window = { startTime: string; endTime: string; headcount: number };

/** The server receives the whole observed role-day so stale edits are refused. */
export function DayNeedEditor({ venue, date, roleId, roleName, today, needs, onBusy, onSaved }: {
  venue: string; date: string; roleId: string; roleName: string; today: string;
  needs: Need[];
  onBusy: (busy: boolean) => void; onSaved: (result: unknown) => void;
}) {
  const t = useTranslations('StaffingDay');
  const router = useRouter();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const busyFeedback = useDelayedFeedback(busy);
  const shown = needs.filter(n => n.date === date && n.roleId === roleId);
  const expected = shown.map(({ startTime, endTime, headcount, weekly, overridden }) => ({ startTime, endTime, headcount, weekly, overridden }));
  async function save(previous: Pick<Window, 'startTime' | 'endTime'> | null, next?: Window) {
    setBusy(true); onBusy(true); setError('');
    try {
      const response = await fetch('/api/owner/calendar/staffing-day', {
        method: next ? 'PATCH' : 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue, date, roleId, expected, ...(next ? {
          previous: previous ? { startTime: previous.startTime, endTime: previous.endTime } : null, next,
        } : {}) }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok || result.error) { setError(t(result.error === 'changed' ? 'changed' : 'error')); return; }
      onSaved(result); router.refresh();
    } catch { setError(t('error')); }
    finally { setBusy(false); onBusy(false); }
  }
  const form = (value?: Need) => <form aria-label={value ? `${t('edit')} ${value.startTime}–${value.endTime}` : t('add')} onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = { startTime: String(data.get('start')), endTime: String(data.get('end')), headcount: Number(data.get('count')) };
    if (next.startTime >= next.endTime) { setError(t('error')); return; }
    void save(value ?? null, next);
  }} className="my-3 grid gap-2">
    <label>{t('start')} <TimeInput required name="start" defaultValue={value?.startTime ?? '09:00'} disabled={busy} /></label>
    <label>{t('end')} <TimeInput required name="end" defaultValue={value?.endTime ?? '17:00'} disabled={busy} /></label>
    <label>{t('count')} <input className={fieldClass} type="number" name="count" min="0" max="999" required defaultValue={value?.headcount ?? 1} disabled={busy} /></label>
    <button className={buttonClass} disabled={busy} type="submit">{t(busyFeedback ? 'saving' : 'save')}</button>
  </form>;
  if (date < today) return null;
  return <section aria-label={t('heading')} className="mt-4 border-t pt-4">
    <h3>{t('heading')}</h3>
    {error && <p role="alert">{error}</p>}
    {shown.map(n => {
      return <div key={`${n.startTime}:${n.endTime}:${n.headcount}:${n.weekly}:${n.overridden}`} className="mt-2">
        <span>{n.startTime}–{n.endTime} · {roleName} · {t('todayWeekly', { count: n.headcount, weekly: n.weekly })}</span>
        <AnimatedDetails label={t('edit')}>{form(n)}</AnimatedDetails>
      </div>;
    })}
    <AnimatedDetails label={t('add')}>{form()}</AnimatedDetails>
    {shown.some(n => n.overridden) && <button type="button" disabled={busy} className={buttonClass} onClick={() => void save(null)}>{t('reset')}</button>}
  </section>;
}
