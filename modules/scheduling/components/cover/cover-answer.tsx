'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { secondaryButtonClass } from '@/components/kit/form-styles';

const known = new Set(['shift_unavailable', 'shift_in_past', 'shift_already_filled', 'cover_expired', 'cover_closed', 'not_pending', 'not_found']);

/**
 * The asked person's answer to one request (ADR 0068): Accept moves it to the
 * manager and fills nothing; Decline ends it. The row leaves the list with the
 * refresh once the request is no longer theirs to answer.
 */
export function CoverAnswer({ requestId, status, shiftLabel }: { requestId: string; status: 'pending' | 'accepted'; shiftLabel: string }) {
  const t = useTranslations('CoverRequests');
  const router = useRouter();
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [done, setDone] = useState<'accepted' | 'declined' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function answer(decision: 'accept' | 'decline') {
    if (busy) return;
    setBusy(decision); setError(null);
    try {
      const response = await fetch(`/api/employee/cover-requests/${requestId}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) { setError(body.error && known.has(body.error) ? body.error : 'unavailable'); return; }
      setDone(decision === 'accept' ? 'accepted' : 'declined');
      router.refresh();
    } catch { setError('unavailable'); }
    finally { setBusy(null); }
  }

  const decisions = (done ?? status) === 'accepted' ? ['decline'] as const : done ? [] : ['accept', 'decline'] as const;
  return (
    <div className="mt-3 space-y-2">
      {error && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(`error_${error}`)}</p>}
      <p role="status" className={done ? 'text-sm leading-6 text-zinc-700 dark:text-zinc-300' : 'sr-only'}>
        {busy ? t('working') : done ? t(`answered_${done}`) : ''}
      </p>
      {status === 'accepted' && !done && <p className="text-sm font-medium">{t('answered_accepted')}</p>}
      <div className="flex flex-wrap gap-3">
        {decisions.map((decision) => (
          <button key={decision} type="button" disabled={busy !== null} aria-busy={busy === decision} className={secondaryButtonClass}
            aria-label={t('respond', { action: t(decision), shift: shiftLabel })} onClick={() => void answer(decision)}>
            {t(busy === decision ? 'working' : decision)}
          </button>
        ))}
      </div>
    </div>
  );
}
