'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type FormError =
  | 'logoMissingFile' | 'logoUnsupportedType' | 'logoTooLarge'
  | 'unauthorized' | 'logoForbidden' | 'notFound' | 'logoInvalidRequest' | 'logoUnavailable'
  | 'logoRemoveInvalidRequest' | 'logoRemoveUnavailable';

// Server-side sniffing is the check that counts (`lib/branding/logo.ts`); this
// only narrows the file picker and gives immediate feedback.
const ACCEPT = 'image/png,image/jpeg,image/webp';
const secondaryClass = 'min-h-12 w-full touch-manipulation select-none rounded-md border border-zinc-500 px-5 py-3 text-base font-medium hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto';

function errorFor(status: number, notFound: boolean, removed: boolean): FormError {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'logoForbidden';
  if (notFound && status === 404) return 'notFound';
  if (status === 413) return 'logoTooLarge';
  if (status === 415) return 'logoUnsupportedType';
  if (status === 400) return removed ? 'logoRemoveInvalidRequest' : 'logoInvalidRequest';
  return removed ? 'logoRemoveUnavailable' : 'logoUnavailable';
}

// Admin passes `businessId`: the response must name that business, and a 404
// means the business is gone. The owner form has neither check.
export function LogoForm({ endpoint, namespace, businessId, initialLogoUrl, logoOrigin }: {
  endpoint: string;
  namespace: 'AdminAccent' | 'OwnerSettings';
  businessId?: string;
  initialLogoUrl: string | null;
  logoOrigin?: string;
}) {
  const t = useTranslations(namespace);
  const kit = useTranslations('Kit');
  const router = useRouter();
  const id = useId();
  const [logoUrl, setLogoUrl] = useState(initialLogoUrl);
  const [done, setDone] = useState<'logoSaved' | 'logoRemoved' | null>(null);
  const [removing, setRemoving] = useState(false);
  // Removal takes effect on the tenant's header at once, so it asks first.
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [requestPending, setRequestPending] = useState(false);
  const pending = requestPending;
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const cancelRemove = useRef<HTMLButtonElement>(null);

  useEffect(() => setLogoUrl(initialLogoUrl), [initialLogoUrl]);
  useEffect(() => {
    if (pending) return;
    submitting.current = false;
    if (done || error) feedback.current?.focus();
  }, [done, error, pending]);

  async function send(init: RequestInit, removed: boolean) {
    if (submitting.current) return;
    submitting.current = true;
    setRemoving(removed);
    setConfirmingRemove(false);
    setRequestPending(true);
    setError(null);
    setDone(null);
    try {
      const response = await fetch(endpoint, { credentials: 'same-origin', ...init });
      const result = await response.json().catch(() => null);
      if (response.status === 200 && (businessId === undefined || result?.businessId === businessId)) {
        setLogoUrl(typeof result?.logoUrl === 'string' ? result.logoUrl : null);
        setDone(removed ? 'logoRemoved' : 'logoSaved');
        if (input.current) input.current.value = '';
        router.refresh();
      } else {
        setError(errorFor(response.status, businessId !== undefined, removed));
      }
    } catch {
      setError(removed ? 'logoRemoveUnavailable' : 'logoUnavailable');
    } finally {
      setRequestPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = input.current?.files?.[0];
    if (!file) {
      setDone(null);
      setError('logoMissingFile');
      return;
    }
    const body = new FormData();
    body.append('logo', file);
    await send({ method: 'POST', body }, false);
  }

  return (
    <form method="post" action={endpoint} encType="multipart/form-data" onSubmit={submit} aria-busy={pending} className="mt-6 space-y-6">
      <noscript><p className="text-sm leading-6">{t('logoJavascriptRequired')}</p></noscript>
      {!logoUrl && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('logoAbsent')}</p>}
      {logoUrl && (
        // The logo route serves the tenant host; admins use its configured public origin.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoOrigin ? `${logoOrigin}${logoUrl}` : logoUrl} alt={t('logoPreviewAlt')} className="h-16 w-auto max-w-full object-contain object-left" />
      )}
      <div className="space-y-2">
        <label htmlFor={`${id}-logo`} className="block text-sm font-medium">{t('logoLabel')}</label>
        <input
          ref={input} id={`${id}-logo`} name="logo" type="file" accept={ACCEPT} disabled={pending}
          aria-invalid={error === 'logoMissingFile' || error === 'logoUnsupportedType' || error === 'logoTooLarge'}
          aria-describedby={`${id}-help`}
          onChange={() => {
            setDone(null);
            setError(null);
            setConfirmingRemove(false);
          }}
          className="block w-full text-base file:mr-3 file:min-h-11 file:cursor-pointer file:touch-manipulation file:rounded-md file:border file:border-zinc-500 file:bg-transparent file:px-4 file:py-2 file:text-base file:font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
        />
        <p id={`${id}-help`} className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('logoHelp')}</p>
      </div>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}{error === 'unauthorized' && <> <a href="/login" className="inline-flex min-h-11 touch-manipulation items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a></>}</p>}
      {done && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(done)}</p>}
      <p role="status" className="sr-only">{pending ? t(removing ? 'logoRemoving' : 'logoSaving') : ''}</p>
      {confirmingRemove && <p className="max-w-prose text-sm leading-6 font-medium">{t('logoRemoveQuestion')}</p>}
      <div className="flex flex-wrap gap-3">
        {confirmingRemove ? (
          <>
            <button type="button" disabled={pending} aria-busy={pending} onClick={() => send({ method: 'DELETE' }, true)} className={`${secondaryClass} text-red-700 dark:text-red-300`}>{t('logoRemove')}</button>
            <button ref={cancelRemove} type="button" disabled={pending} aria-busy={pending} onClick={() => setConfirmingRemove(false)} className={secondaryClass}>{kit('cancel')}</button>
          </>
        ) : (
          <>
            <button type="submit" disabled={pending} aria-busy={pending} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(pending && !removing ? 'logoSaving' : 'logoSave')}</button>
            {logoUrl && (
              <button type="button" disabled={pending} aria-busy={pending} onClick={() => {
                setDone(null);
                setError(null);
                setConfirmingRemove(true);
                // Cancel is the safe focus, as in Menu's danger pattern (components/kit/menu.tsx).
                requestAnimationFrame(() => cancelRemove.current?.focus());
              }} className={secondaryClass}>{t(pending && removing ? 'logoRemoving' : 'logoRemove')}</button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
