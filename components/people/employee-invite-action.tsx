'use client';

import { useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { dayFormat } from '@/lib/i18n/dates';
import type { EmployeeInvitationState } from '@/lib/people/employee-invitations';
import { secondaryButtonClass, useFormSubmit } from '../kit/form-kit';
import { useDelayedPending } from '../kit/use-delayed-pending';

/**
 * The sign-in state of one person and the actions that change it (§3.6), in
 * the person page's Access section.
 *
 * The status is always a sentence, never a colour or an icon alone, and an
 * expired invitation says so rather than reading as "never invited" — the owner
 * sent something and needs to see that it lapsed. A send confirms who it went
 * to until the next click here.
 */
export function EmployeeInviteAction({ employeeId, email, invitation, timeZone }: {
  employeeId: string;
  email: string | null;
  invitation: EmployeeInvitationState;
  /** The tenant's; the server and the browser would otherwise each use their own. */
  timeZone: string;
}) {
  const t = useTranslations('OwnerEmployees');
  const locale = useLocale();
  const { pending, error, feedback, send, sendDelete } = useFormSubmit();
  const showPending = useDelayedPending(pending);
  const [sent, setSent] = useState(false);
  // Revoke asks first (the link dies at once); Cancel is the safe focus, as in
  // the shift panel's delete and the erasure actions.
  const [confirming, setConfirming] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  const endpoint = `/api/owner/employees/${employeeId}/invitation`;
  const live = invitation.status === 'pending';

  return (
    <div className="space-y-2">
      <p className="text-base leading-7">
        {live && invitation.expiresAt
          ? t('accessInvited', { date: dayFormat(locale, { day: 'numeric', month: 'long', timeZone }).format(new Date(invitation.expiresAt)) })
          : t(invitation.status === 'accepted' ? 'accessSignsIn'
            : invitation.status === 'expired' ? 'accessExpired' : email ? 'accessNotInvited' : 'accessNeedsEmail')}
      </p>
      {invitation.status !== 'accepted' && email && !confirming && (
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={pending} aria-busy={pending} className={secondaryButtonClass}
            onClick={() => { setSent(false); void send(endpoint, {}, 'invitation', () => setSent(true)); }}>
            {t(showPending ? 'inviteSending' : invitation.status === 'not_invited' ? 'inviteSend' : 'inviteAgain')}
          </button>
          {live && (
            <button type="button" disabled={pending} className={secondaryButtonClass}
              onClick={() => { setSent(false); setConfirming(true); requestAnimationFrame(() => cancel.current?.focus()); }}>
              {t('inviteRevoke')}
            </button>
          )}
        </div>
      )}
      {confirming && (
        <div role="group" aria-labelledby={questionId} className="space-y-3">
          <p id={questionId} className="text-sm leading-6 font-medium [overflow-wrap:anywhere]">{t('inviteRevokeQuestion', { email: email ?? '' })}</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending} aria-busy={pending} className={secondaryButtonClass}
              onClick={() => void sendDelete(endpoint, () => setConfirming(false))}>
              {t(showPending ? 'inviteRevoking' : 'inviteRevokeConfirm')}
            </button>
            <button ref={cancel} type="button" disabled={pending} className={secondaryButtonClass} onClick={() => setConfirming(false)}>
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
        </p>
      )}
      {sent && !pending && (
        <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 [overflow-wrap:anywhere] focus:outline-none dark:text-zinc-300">
          {t('inviteSent', { email: email ?? '' })}
        </p>
      )}
      <p role="status" className="sr-only">{pending ? t(confirming ? 'inviteRevoking' : 'inviteSending') : ''}</p>
    </div>
  );
}
