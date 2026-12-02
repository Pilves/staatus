'use client';

import { useId, useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type Outcome = 'approved' | 'declined' | 'unauthorized' | 'forbidden' | 'notFound' | 'alreadyHandled' | 'invalidName'
  | 'invalidSubdomain' | 'reservedSubdomain' | 'subdomainTaken' | 'accountIneligible' | 'unavailable';
const errors: Record<string, Outcome> = {
  unauthorized: 'unauthorized', forbidden: 'forbidden', not_found: 'notFound', already_handled: 'alreadyHandled',
  invalid_name: 'invalidName', invalid_subdomain: 'invalidSubdomain', reserved_subdomain: 'reservedSubdomain',
  subdomain_taken: 'subdomainTaken', account_ineligible: 'accountIneligible',
};

const inputClass = 'min-h-11 w-full rounded-md border border-zinc-300 bg-transparent px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:border-zinc-700';
const buttonClass = 'min-h-11 touch-manipulation rounded-md px-4 text-base font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait';

/** Approve (pre-filled, editable business form) or decline one new account request. */
export function AccountRequestActions({ requestId, initialName, initialSubdomain, rootDomain }: {
  requestId: string; initialName: string; initialSubdomain: string; rootDomain: string;
}) {
  const t = useTranslations('AdminAccountRequests');
  const router = useRouter();
  const id = useId();
  const [pending, setPending] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Decline cannot be undone, so it asks first; Cancel is the safe focus.
  const [confirming, setConfirming] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const busy = pending || refreshing;

  async function send(action: 'approve' | 'decline', body?: object) {
    setPending(true);
    setOutcome(null);
    try {
      const response = await fetch(`/api/admin/account-requests/${requestId}/${action}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      const result = await response.json().catch(() => null);
      if (response.ok) {
        setOutcome(action === 'approve' ? 'approved' : 'declined');
        startRefresh(() => router.refresh());
      } else {
        setOutcome(errors[result?.error] ?? 'unavailable');
      }
    } catch {
      setOutcome('unavailable');
    } finally {
      setPending(false);
    }
  }

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    void send('approve', { name: data.get('name'), subdomain: data.get('subdomain') });
  }

  const done = outcome === 'approved' || outcome === 'declined';
  return (
    <div className="mt-4 space-y-4">
      <form onSubmit={approve} aria-busy={busy} className="space-y-4">
        <fieldset disabled={busy || done} className="space-y-4">
          <legend className="text-sm font-medium">{t('approveTitle')}</legend>
          <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('approveHelp')}</p>
          <div className="space-y-1">
            <label htmlFor={`${id}-name`} className="block text-sm">{t('name')}</label>
            <input id={`${id}-name`} name="name" required maxLength={200} defaultValue={initialName} className={inputClass} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-subdomain`} className="block text-sm">{t('subdomain')}</label>
            <div className="flex items-center gap-2">
              <input id={`${id}-subdomain`} name="subdomain" required maxLength={63} defaultValue={initialSubdomain} autoCapitalize="none" spellCheck={false} className={inputClass} />
              <span className="shrink-0 text-sm text-zinc-600 dark:text-zinc-400">.{rootDomain}</span>
            </div>
          </div>
          {confirming
            ? (
              <div role="group" aria-labelledby={`${id}-decline-question`} className="space-y-3">
                <p id={`${id}-decline-question`} className="text-sm leading-6 font-medium">{t('declineQuestion')}</p>
                <div className="flex flex-wrap gap-3">
                  <button type="button" onClick={() => void send('decline')} className={`${buttonClass} border border-zinc-300 dark:border-zinc-700`}>{t('declineConfirm')}</button>
                  <button ref={cancel} type="button" onClick={() => setConfirming(false)} className={`${buttonClass} border border-zinc-300 dark:border-zinc-700`}>{t('cancel')}</button>
                </div>
              </div>
            )
            : (
              <div className="flex flex-wrap gap-3">
                <button type="submit" className={`${buttonClass} bg-accent text-[var(--on-accent)]`}>{t('approve')}</button>
                <button type="button" onClick={() => { setConfirming(true); requestAnimationFrame(() => cancel.current?.focus()); }} className={`${buttonClass} border border-zinc-300 dark:border-zinc-700`}>{t('decline')}</button>
              </div>
            )}
        </fieldset>
      </form>
      <p role={outcome && !done ? 'alert' : 'status'} className={`text-sm leading-6 ${outcome && !done ? 'text-red-700 dark:text-red-300' : ''}`}>
        {busy ? t('saving') : outcome ? t(`outcome_${outcome}`) : ''}
      </p>
    </div>
  );
}
