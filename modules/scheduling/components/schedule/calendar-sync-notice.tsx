'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { PeriodSyncState } from '../../server/calendar/sync-state';
import { failedPeriodIds, nextPollDelay, syncNoticeStatus } from '../../server/calendar-sync-notice';

/**
 * After a publish, follow the venue's Google Calendar sync for about a minute
 * and say how it went (§3.5; QA 2026-10-07 P1). Text only: `role="status"` on
 * the workspace notice announces each change, and nothing moves.
 *
 * `start` begins a watch; a later call, or unmounting, abandons the earlier
 * one. Retry re-queues every failed published period through the same
 * operation the period page uses, then watches again.
 */
export function useCalendarSyncNotice(venue: string): { start: () => void; notice: ReactNode } {
  const t = useTranslations('ScheduleCalendar');
  const [periods, setPeriods] = useState<PeriodSyncState[] | null | undefined>(undefined);
  const [elapsed, setElapsed] = useState(0);
  const [retry, setRetry] = useState<'idle' | 'busy' | 'failed'>('idle');
  const watch = useRef(0);

  const start = useCallback(() => {
    const id = ++watch.current, startedAt = Date.now();
    setPeriods(undefined);
    setElapsed(0);
    setRetry('idle');
    const poll = async () => {
      if (id !== watch.current) return;
      let next: PeriodSyncState[] | null | undefined;
      try {
        const response = await fetch(`/api/owner/calendar/sync?venue=${venue}`, { cache: 'no-store' });
        if (response.ok) next = ((await response.json()) as { periods: PeriodSyncState[] | null }).periods;
      } catch {}
      if (id !== watch.current) return;
      const now = Date.now() - startedAt;
      if (next !== undefined) setPeriods(next);
      setElapsed(now);
      // A failed fetch keeps the watch going; only an answer can end it early.
      const status = next === undefined ? 'pending' : syncNoticeStatus(next, now);
      const delay = nextPollDelay(now);
      if (status === 'pending' && delay !== null) setTimeout(poll, delay);
    };
    void poll();
  }, [venue]);
  useEffect(() => () => { watch.current++; }, []);

  async function retryFailed() {
    setRetry('busy');
    try {
      const responses = await Promise.all(failedPeriodIds(periods).map((periodId) =>
        fetch(`/api/owner/periods/${encodeURIComponent(periodId)}/calendar/retry`, { method: 'POST' })));
      if (responses.some((response) => !response.ok)) throw new Error('retry_failed');
      start();
    } catch {
      setRetry('failed');
    }
  }

  const status = periods === undefined ? null : syncNoticeStatus(periods, elapsed);
  if (status === null) return { start, notice: null };
  return {
    start,
    notice: (
      <span>
        {t(`sync_${status}`)}
        {status === 'failed' && (
          <>
            {' '}
            <button type="button" disabled={retry === 'busy'} onClick={retryFailed}>{t('syncRetry')}</button>
            {retry === 'failed' && <> {t('syncRetryFailed')}</>}
          </>
        )}
      </span>
    ),
  };
}
