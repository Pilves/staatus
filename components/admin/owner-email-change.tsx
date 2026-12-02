'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, useFormSubmit } from '@/components/kit/form-kit';
import { formatMoment } from '@/lib/i18n/dates';

type Pending = { email: string; expiresAt: string; status: 'pending' | 'expired' };

/**
 * One owner's login email change on the admin business page (ADR 0052). The
 * admin only requests it: the status line says the change waits for the new
 * address to confirm, so nobody reads a request as a done change.
 */
export function OwnerEmailChange({ businessId, owner, timeZone }: {
  businessId: string;
  owner: { id: string; email: string; emailChange?: Pending };
  /** The business's own zone; the link expiry is read in it, as the invitation's is. */
  timeZone: string;
}) {
  const t = useTranslations('AdminOwnerEmail');
  const locale = useLocale();
  const id = useId();
  const { pending, error, feedback, send, sendDelete } = useFormSubmit();
  const [result, setResult] = useState<{ sent: string } | 'cancelled' | null>(null);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const endpoint = `/api/admin/businesses/${businessId}/owner/${owner.id}/email`;
  const change = owner.emailChange;

  function request(email: string) {
    setResult(null);
    void send(endpoint, { email }, 'change', (record) => setResult({ sent: (record as { email: string }).email }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim().toLowerCase();
    const valid = Boolean(email) && email.length <= 320 && Boolean(input.current?.validity.valid);
    setInvalid(!valid);
    if (valid) request(email);
    else input.current?.focus();
  }

  return (
    <div className="mt-2 space-y-3">
      {change && (
        <div className="space-y-1 text-sm leading-6 [overflow-wrap:anywhere]">
          <p className="font-medium">{t(change.status, { email: change.email })}</p>
          <p className="text-zinc-600 dark:text-zinc-400">
            {t(change.status === 'expired' ? 'expiredAt' : 'expiresAt', { date: formatMoment(locale, new Date(change.expiresAt), timeZone) })}
          </p>
          <p className={helpClass}>{t('resendHelp')}</p>
          <div className="flex flex-wrap gap-3 pt-2">
            <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => request(change.email)}>
              {t('resend')}
            </button>
            <button type="button" disabled={pending} className={secondaryButtonClass}
              onClick={() => { setResult(null); void sendDelete(endpoint, () => setResult('cancelled')); }}>
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
      <details>
        <summary className="min-h-11 w-fit cursor-pointer rounded-sm py-2 text-sm underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
          {t('change')}
        </summary>
        <form method="post" action={endpoint} noValidate onSubmit={submit} aria-busy={pending} className="mt-4 max-w-md space-y-6">
          <div className="space-y-2">
            <label htmlFor={`${id}-email`} className={labelClass}>{t('newEmail')}</label>
            <input ref={input} id={`${id}-email`} name="email" type="email" required maxLength={320} autoComplete="off"
              autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" enterKeyHint="send" disabled={pending}
              aria-invalid={invalid} aria-describedby={`${id}-help${invalid ? ` ${id}-error` : ''}`} className={fieldClass} />
            <p id={`${id}-help`} className={helpClass}>{t('help', { email: owner.email })}</p>
            {invalid && <p id={`${id}-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('invalidEmail')}</p>}
          </div>
          <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(pending ? 'sending' : 'send')}</button>
        </form>
      </details>
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
        </p>
      )}
      {result && !pending && (
        <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 [overflow-wrap:anywhere] focus:outline-none dark:text-zinc-300">
          {result === 'cancelled' ? t('cancelled') : t('sent', { email: result.sent })}
        </p>
      )}
      <p role="status" className="sr-only">{pending ? t('working') : ''}</p>
    </div>
  );
}
