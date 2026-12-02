'use client';

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { formatMoment } from '@/lib/i18n/dates';
import { OwnerEmailChange } from './owner-email-change';

type OwnerError = 'invalidEmail' | 'account_not_found' | 'account_ineligible' | 'owner_exists' | 'membership_exists' | 'unauthorized' | 'forbidden' | 'notFound' | 'unavailable' | 'invitationUnavailable';

export function OwnerForm({ businessId, owners, invitation, timeZone }: {
  businessId: string;
  owners: { id: string; email: string; emailChange?: { email: string; expiresAt: string; status: 'pending' | 'expired' } }[];
  invitation: { email: string; expiresAt: string; status: 'pending' | 'expired' } | null;
  /** The business's own zone; the invitation expiry is read in it (ADR 0033). */
  timeZone: string;
}) {
  const t = useTranslations('AdminOwner');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const [requestPending, setRequestPending] = useState(false);
  const [refreshPending, startRefresh] = useTransition();
  const [mode, setMode] = useState<'assign' | 'invite'>(invitation ? 'invite' : 'assign');
  const [success, setSuccess] = useState<{ kind: 'assigned' | 'invitationQueued'; email: string } | null>(null);
  const [error, setError] = useState<OwnerError | null>(null);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const pending = requestPending || refreshPending;
  const fieldError = error === 'invalidEmail' || error === 'account_not_found' || error === 'account_ineligible' || error === 'membership_exists';
  const endpoint = `/api/admin/businesses/${businessId}/${mode === 'assign' ? 'owner' : 'invitation'}`;
  const pendingLabel = mode === 'assign' ? 'assigning' : 'queueing';

  useEffect(() => {
    if (pending) return;
    submitting.current = false;
    if (fieldError) emailInput.current?.focus();
    else if (error || success) feedback.current?.focus();
  }, [pending, fieldError, error, success]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || refreshPending) return;
    setError(null);
    setSuccess(null);
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim().toLowerCase();
    if (!email || email.length > 320 || !emailInput.current?.validity.valid) {
      setError('invalidEmail');
      emailInput.current?.focus();
      return;
    }
    submitting.current = true;
    setRequestPending(true);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      const result = await response.json().catch(() => null);
      if (mode === 'assign' && response.status === 200 && result?.business?.id === businessId && typeof result?.owner?.id === 'string' && typeof result?.owner?.email === 'string') {
        setSuccess({ kind: 'assigned', email: result.owner.email });
        startRefresh(() => router.refresh());
      } else if (mode === 'invite' && response.status === 202 && result?.invitation?.businessId === businessId && typeof result?.invitation?.id === 'string' && typeof result?.invitation?.email === 'string' && typeof result?.invitation?.expiresAt === 'string' && Number.isFinite(Date.parse(result.invitation.expiresAt))) {
        setSuccess({ kind: 'invitationQueued', email: result.invitation.email });
        startRefresh(() => router.refresh());
      } else if ([400, 404, 409].includes(response.status) && ['account_not_found', 'account_ineligible', 'owner_exists', 'membership_exists'].includes(result?.error)) {
        setError(result.error);
      } else {
        setError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : response.status === 404 ? 'notFound' : response.status === 400 ? 'invalidEmail' : mode === 'assign' ? 'unavailable' : 'invitationUnavailable');
      }
    } catch {
      setError(mode === 'assign' ? 'unavailable' : 'invitationUnavailable');
    } finally {
      setRequestPending(false);
    }
  }

  return (
    <div className="mt-3 space-y-5">
      {owners.length ? (
        <>
          <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('currentOwners')}</p>
          <ul className="space-y-4 text-base leading-7">
            {owners.map((owner) => (
              <li key={owner.id}>
                <p className="[overflow-wrap:anywhere]">{owner.email}</p>
                <OwnerEmailChange businessId={businessId} owner={owner} timeZone={timeZone} />
              </li>
            ))}
          </ul>
          <p className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('reassignmentUnavailable')}</p>
        </>
      ) : (
        <>
          <p className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('empty')}</p>
          {invitation && (
            <div className="space-y-1 text-sm leading-6 [overflow-wrap:anywhere]">
              <p className="font-medium">{t(invitation.status === 'expired' ? 'invitationExpired' : 'invitationPending')}</p>
              <p>{invitation.email}</p>
              <p className="text-zinc-600 dark:text-zinc-400">{t(invitation.status === 'expired' ? 'expiredAt' : 'expiresAt', { date: formatMoment(locale, new Date(invitation.expiresAt), timeZone) })}</p>
            </div>
          )}
          <details open={!invitation}>
            <summary className="min-h-11 w-fit cursor-pointer rounded-sm py-2 text-sm underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{t(invitation ? 'manageInvitation' : 'addOwner')}</summary>
            <form method="post" action={endpoint} noValidate onSubmit={submit} aria-busy={pending} className="mt-4 space-y-6">
              <fieldset disabled={pending} className="space-y-1">
                <legend className="mb-2 text-sm font-medium">{t('method')}</legend>
                {(['assign', 'invite'] as const).map((choice) => (
                  <label key={choice} className="flex min-h-11 w-fit cursor-pointer touch-manipulation items-center gap-3 py-2 text-sm leading-6">
                    <input type="radio" name="ownerMethod" value={choice} checked={mode === choice} onChange={() => { setMode(choice); setError(null); setSuccess(null); }} className="size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent" />
                    {t(choice === 'assign' ? 'existingAccount' : 'newAccount')}
                  </label>
                ))}
              </fieldset>
              <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
              <div className="max-w-md space-y-2">
                <label htmlFor={`${id}-email`} className="block text-sm font-medium">{t(mode === 'assign' ? 'email' : 'invitationEmail')}</label>
                <input ref={emailInput} id={`${id}-email`} name="email" type="email" defaultValue={invitation?.email ?? ''} required maxLength={320} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" enterKeyHint="go" disabled={pending} aria-invalid={fieldError} aria-describedby={`${id}-help${fieldError ? ` ${id}-error` : ''}`} className="min-h-12 w-full rounded-md border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50" />
                <p id={`${id}-help`} className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(mode === 'assign' ? 'emailHelp' : 'invitationEmailHelp')}</p>
                {fieldError && <p id={`${id}-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(error)}</p>}
              </div>
              {invitation && <p className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(mode === 'invite' ? 'replacementHelp' : 'assignmentReplacesInvitation')}</p>}
              <p role="status" className="sr-only">{pending ? t(pendingLabel) : ''}</p>
              <button type="submit" disabled={pending} aria-busy={pending} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(pending ? pendingLabel : mode === 'assign' ? 'assign' : invitation ? 'replaceInvitation' : 'queueInvitation')}</button>
            </form>
          </details>
        </>
      )}
      {error && !fieldError && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}{error === 'unauthorized' && <> <a href="/login" className="inline-flex min-h-11 touch-manipulation items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a></>}</p>}
      {success && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 [overflow-wrap:anywhere] focus:outline-none dark:text-zinc-300">{success.kind === 'invitationQueued' && owners.length ? t('ownershipChanged') : t(success.kind, { email: success.email })}</p>}
    </div>
  );
}
