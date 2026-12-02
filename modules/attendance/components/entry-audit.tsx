'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { dayFormat } from '@/lib/i18n/dates';
import { secondaryButtonClass } from '@/components/kit/form-kit';
import type { CorrectionView } from '@/modules/attendance/server/corrections';
import { MotionSurface, useDelayedPending } from './motion';

/**
 * The append-only audit of one entry, fetched when a manager asks for it.
 *
 * It is loaded on demand rather than with the day: most rows are never
 * corrected, and a day view that joined every audit row would pay for the
 * exception on every render. The list only grows — nothing in the product
 * updates or deletes a correction — so there is nothing to keep in sync once
 * it has been read.
 */
export function EntryAudit({ entryId, timeZone }: { entryId: string; timeZone: string }) {
  const t = useTranslations('OwnerAttendance');
  const locale = useLocale();
  const [corrections, setCorrections] = useState<CorrectionView[] | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [shown, setShown] = useState(false);
  const showLoading = useDelayedPending(state === 'loading');

  const at = dayFormat(locale, { timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const stamp = (iso: string) => at.format(new Date(iso));
  const clock = (iso: string | null) => (iso === null ? t('none') : stamp(iso));

  async function toggle() {
    if (shown) { setShown(false); return; }
    setShown(true);
    if (corrections !== null || state === 'loading') return;
    setState('loading');
    try {
      const response = await fetch(`/api/owner/attendance/entries/${entryId}/corrections`, {
        credentials: 'same-origin',
      });
      const body = await response.json().catch(() => null) as { corrections?: CorrectionView[] } | null;
      if (!response.ok || !body?.corrections) { setState('failed'); return; }
      setCorrections(body.corrections);
      setState('idle');
    } catch {
      setState('failed');
    }
  }

  return (
    <div className="mt-2">
      <button type="button" aria-expanded={shown} className={secondaryButtonClass} onClick={() => void toggle()}>
        {t(shown ? 'hideAudit' : 'showAudit')}
      </button>
      {shown && (
        <MotionSurface><div className="mt-3 border-l-2 border-zinc-300 py-1 pl-5 dark:border-zinc-700">
          {state === 'loading' && <p role="status" className={showLoading ? 'text-sm leading-6' : 'sr-only'}>{t('auditLoading')}</p>}
          {state === 'failed' && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('auditFailed')}</p>}
          {corrections?.length === 0 && <p className="text-sm leading-6">{t('auditEmpty')}</p>}
          {corrections && corrections.length > 0 && (
            <ul className="space-y-4">
              {corrections.map((correction) => (
                <li key={correction.id} className="text-sm leading-6">
                  <p className="font-medium">
                    {correction.employeeAdded ? t('employeeAdded') : correction.employeeEdited ? t('employeeEdited') : t(`kind_${correction.kind}`)} · <span className="tabular-nums">{stamp(correction.correctedAt)}</span>
                  </p>
                  <p className="text-zinc-600 dark:text-zinc-400">
                    {t('auditBy', { who: correction.correctedBy ?? t('system') })}
                  </p>
                  <p className="[overflow-wrap:anywhere]">
                    {correction.beforeClockedInAt === null && correction.beforeClockedOutAt === null
                      ? t('auditNoPrior')
                      : `${clock(correction.beforeClockedInAt)}–${clock(correction.beforeClockedOutAt)}`}
                    {' → '}
                    {clock(correction.afterClockedInAt)}–{clock(correction.afterClockedOutAt)}
                  </p>
                  <p className="[overflow-wrap:anywhere]">{correction.reason}</p>
                </li>
              ))}
            </ul>
          )}
        </div></MotionSurface>
      )}
    </div>
  );
}
