'use client';

import { useRef, useState } from 'react';
import { Check, XCircle } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { icon } from '../../../../components/icon';
import { secondaryButtonClass, useFormSubmit } from '../../../../components/kit/form-kit';
import { useQueueMoveOn } from '../dashboard/requests-panel';

/**
 * The manager's one action per request (§3.9 "One action to approve or
 * decline"). Neither answer is destructive — a declined swap changes nothing
 * and an approved one is a reassignment — so neither asks a second time.
 */
export function SwapDecision({ swapId, context }: { swapId: string; context?: string }) {
  const t = useTranslations('OwnerSwaps');
  const { pending, saved, error, feedback, send } = useFormSubmit();
  const moveOn = useQueueMoveOn();
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<'approve' | 'decline' | null>(null);
  const done = saved && !pending;

  // As in `LeaveDecision`: one status node, focus moves on to the next request.
  return (
    <div ref={root} className="space-y-3">
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      <p role="status" className={done ? 'text-sm leading-6 text-zinc-700 dark:text-zinc-300' : 'sr-only'}>{pending ? t('saving') : done ? t('decided') : ''}</p>
      {!done && (
        <div className="flex flex-wrap gap-3">
          {(['approve', 'decline'] as const).map((decision) => (
            <button key={decision} type="button" aria-label={context ? `${t(pending && chosen === decision ? 'saving' : decision)} · ${context}` : undefined} disabled={pending} aria-busy={pending && chosen === decision} data-decision={decision} className={`${secondaryButtonClass} inline-flex items-center gap-2`}
              onClick={() => { setChosen(decision); void send(`/api/owner/swaps/${swapId}`, { decision }, 'swap', () => { if (root.current) moveOn(root.current); }); }}>
              {decision === 'approve' ? <Check size={18} {...icon} /> : <XCircle size={18} {...icon} />}
              {t(pending && chosen === decision ? 'saving' : decision)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
