'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { businessFieldErrors, validateBusinessInput } from '@/lib/admin/input';

type FieldError = 'invalid_name' | 'invalid_subdomain' | 'reserved_subdomain' | 'subdomain_taken';
type FieldErrors = { name?: FieldError; subdomain?: FieldError };
type FormError = 'unauthorized' | 'forbidden' | 'unavailable';
const inputClass = 'min-h-12 w-full rounded-md border border-zinc-500 aria-[invalid=true]:border-red-700 dark:aria-[invalid=true]:border-red-300 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50';
const errorClass = 'text-sm leading-6 text-red-700 dark:text-red-300';

export function BusinessForm({ initiallyOpen = false }: { initiallyOpen?: boolean }) {
  const t = useTranslations('AdminBusinesses');
  const router = useRouter();
  const id = useId();
  // A first creation refresh must keep its confirmation visible.
  const [defaultOpen] = useState(initiallyOpen);
  const [pending, setPending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<FormError | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error || created !== null) feedback.current?.focus();
  }, [error, created]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setError(null);
    setCreated(null);
    setFieldErrors({});
    const values = { name: data.get('name'), subdomain: data.get('subdomain') };
    const input = validateBusinessInput(values);

    // Every invalid field is marked; focus goes to the first.
    function showFieldErrors(errors: FieldErrors) {
      setFieldErrors(errors);
      requestAnimationFrame(() => (form.elements.namedItem(errors.name ? 'name' : 'subdomain') as HTMLInputElement)?.focus());
    }

    if (input.error) {
      showFieldErrors(businessFieldErrors(values));
      return;
    }

    // State alone cannot stop two submissions in the same event tick.
    submitting.current = true;
    setPending(true);
    try {
      const response = await fetch('/api/admin/businesses', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input.data),
      });
      const result = await response.json().catch(() => null);
      if (response.status === 201 && typeof result?.business?.id === 'string' && typeof result.business.name === 'string') {
        form.reset();
        setCreated(result.business.name);
        router.refresh();
      } else if ((response.status === 400 || response.status === 409) && ['invalid_name', 'invalid_subdomain', 'reserved_subdomain', 'subdomain_taken'].includes(result?.error)) {
        showFieldErrors(result.error === 'invalid_name' ? { name: result.error } : { subdomain: result.error });
      } else {
        setError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : 'unavailable');
      }
    } catch {
      setError('unavailable');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  const nameError = fieldErrors.name !== undefined;
  const subdomainError = fieldErrors.subdomain !== undefined;

  return (
    <details open={defaultOpen} className="mt-10 border-t border-zinc-300 pt-6 dark:border-zinc-700">
      <summary className="min-h-11 w-fit cursor-pointer rounded-sm py-2 text-base font-medium outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{t('createTitle')}</summary>
      <p className="mt-2 mb-6 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('createHelp')}</p>
      <form method="post" action="/api/admin/businesses" noValidate onSubmit={submit} aria-busy={pending} className="space-y-6">
        <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
        <div className="grid items-start gap-6 sm:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor={`${id}-name`} className="block text-sm font-medium">{t('name')}</label>
            <input id={`${id}-name`} name="name" type="text" required autoComplete="organization" enterKeyHint="next" disabled={pending} aria-invalid={nameError} aria-describedby={nameError ? `${id}-name-error` : undefined} className={inputClass} />
            {nameError && <p id={`${id}-name-error`} role="alert" className={errorClass}>{t('invalid_name')}</p>}
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-subdomain`} className="block text-sm font-medium">{t('subdomain')}</label>
            <input id={`${id}-subdomain`} name="subdomain" type="text" required maxLength={63} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" disabled={pending} aria-invalid={subdomainError} aria-describedby={`${id}-subdomain-help${subdomainError ? ` ${id}-subdomain-error` : ''}`} className={inputClass} />
            <p id={`${id}-subdomain-help`} className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('subdomainHelp')}</p>
            {fieldErrors.subdomain && <p id={`${id}-subdomain-error`} role="alert" className={errorClass}>{t(fieldErrors.subdomain)}</p>}
          </div>
        </div>
        {error && <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>{t(error)}{error === 'unauthorized' && <> <a href="/login" className="inline-flex min-h-11 items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a></>}</p>}
        {created !== null && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 [overflow-wrap:anywhere] focus:outline-none dark:text-zinc-300">{t('created', { name: created })}</p>}
        <p role="status" className="sr-only">{pending ? t('creating') : ''}</p>
        <button type="submit" disabled={pending} aria-busy={pending} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(pending ? 'creating' : 'create')}</button>
      </form>
    </details>
  );
}
