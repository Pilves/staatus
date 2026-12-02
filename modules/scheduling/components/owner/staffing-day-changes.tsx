'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { secondaryButtonClass } from '@/components/kit/form-kit';
import type { StaffingDayChange } from '../../server/staffing-day-read';

export function StaffingDayChanges({ venue, changes, page, hasNext }: { venue: string; changes: StaffingDayChange[]; page: number; hasNext: boolean }) {
  const t = useTranslations('StaffingDay'), router = useRouter(), locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  if (!changes.length && page === 1) return null;
  async function reset(change: StaffingDayChange) {
    setBusy(`${change.date}:${change.roleId}`); setError('');
    try {
      const response = await fetch('/api/owner/calendar/staffing-day', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue, date: change.date, roleId: change.roleId,
          expected: change.windows.map(({ startTime, endTime, headcount, weekly, overridden }) => ({ startTime, endTime, headcount, weekly, overridden })) }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok || result.error) { setError(t(result.error === 'changed' ? 'changed' : 'error')); return; }
      router.refresh();
    } catch { setError(t('error')); }
    finally { setBusy(''); }
  }
  return <section className="mt-8" aria-labelledby="staffing-day-changes">
    <h2 id="staffing-day-changes" className="text-xl font-medium">{t('upcoming')}</h2>
    {error && <p role="alert">{error}</p>}
    <ul className="mt-3 space-y-3">{changes.map(change => <li key={`${change.date}:${change.roleId}`}>
      {change.windows.filter(w => w.overridden).map(w => <p key={`${w.startTime}:${w.endTime}`}>
        {t('upcomingItem', { date: change.date, role: change.roleName, start: w.startTime, end: w.endTime, count: w.headcount })}
      </p>)}
      <button type="button" aria-label={`${t(busy === `${change.date}:${change.roleId}` ? 'saving' : 'reset')} · ${change.roleName} · ${date.format(new Date(`${change.date}T00:00:00Z`))}`} className={secondaryButtonClass} disabled={!!busy} onClick={() => void reset(change)}>
        {busy === `${change.date}:${change.roleId}` ? t('saving') : t('reset')}
      </button>
    </li>)}</ul>
    <nav aria-label={t('upcoming')} className="mt-4 flex gap-4">
      {page > 1 && <Link className={secondaryButtonClass} href={`?dayPage=${page - 1}`}>{t('previous')}</Link>}
      {hasNext && <Link className={secondaryButtonClass} href={`?dayPage=${page + 1}`}>{t('next')}</Link>}
    </nav>
  </section>;
}
