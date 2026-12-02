'use client';

import { useRef, useState } from 'react';
import { Check, XCircle } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { icon } from '../../../../components/icon';
import { secondaryButtonClass, useFormSubmit } from '../../../../components/kit/form-kit';
import { useQueueMoveOn } from '../dashboard/requests-panel';

/**
 * One decision per request (§3.8). Approving writes the blocking availability
 * exception server-side, so the queue only sends the verdict.
 *
 * `cover` is the published shifts approval takes the person off: the first
 * one's day, formatted, and its Overview link. Once approved, the panel names
 * them with that link as the next step (§3.9).
 */
export function LeaveDecision({ leaveRequestId, cover, canApprove, context }: {
  leaveRequestId: string;
  canApprove: boolean;
  context?: string;
  cover?: { count: number; day: string; href: string };
}) {
  const t = useTranslations('OwnerLeave');
  const { pending, saved, error, feedback, send } = useFormSubmit();
  const moveOn = useQueueMoveOn();
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<'approve' | 'decline' | null>(null);
  const done = saved && !pending;

  const decide = (decision: 'approve' | 'decline') => {
    setChosen(decision);
    void send(`/api/owner/leave/${leaveRequestId}`, { decision }, 'request', () => {
      const href = cover && new URL(cover.href, window.location.origin);
      const current = new URL(window.location.href);
      if (href && current.pathname === '/manager' && current.searchParams.get('home') === '1') href.searchParams.set('home', '1');
      if (root.current) moveOn(root.current, decision === 'approve' && cover && href
        ? { message: t('approvedNeedsCover', { count: cover.count }), link: t('openCoverDay', { day: cover.day }), href: `${href.pathname}${href.search}` }
        : undefined);
    });
  };

  // The status line is one node from Saving… to saved, so the outcome is
  // announced while focus has already moved on to the next request.
  return (
    <div ref={root} className="space-y-3">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
        </p>
      )}
      <p role="status" className={done ? 'text-sm leading-6 text-zinc-700 dark:text-zinc-300' : 'sr-only'}>
        {pending ? t('saving') : done ? t('decided') : ''}
      </p>
      {!done && (
        <div className="flex flex-wrap gap-3">
          {canApprove && <button type="button" aria-label={context ? `${t(pending && chosen === 'approve' ? 'saving' : 'approve')} · ${context}` : undefined} disabled={pending} aria-busy={pending && chosen === 'approve'} data-decision="approve" className={`${secondaryButtonClass} inline-flex items-center gap-2`} onClick={() => decide('approve')}>
            <Check size={18} {...icon} />
            {t(pending && chosen === 'approve' ? 'saving' : 'approve')}
          </button>}
          <button type="button" aria-label={context ? `${t(pending && chosen === 'decline' ? 'saving' : 'decline')} · ${context}` : undefined} disabled={pending} aria-busy={pending && chosen === 'decline'} data-decision="decline" className={`${secondaryButtonClass} inline-flex items-center gap-2`} onClick={() => decide('decline')}>
            <XCircle size={18} {...icon} />
            {t(pending && chosen === 'decline' ? 'saving' : 'decline')}
          </button>
        </div>
      )}
    </div>
  );
}
