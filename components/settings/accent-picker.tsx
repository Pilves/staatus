'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type FormError = 'invalidHex' | 'unauthorized' | 'forbidden' | 'notFound' | 'invalidRequest' | 'unavailable';

const HEX6 = /^#[0-9a-fA-F]{6}$/;

export function AccentPicker({ initialAccent }: { initialAccent: string | null }) {
  const t = useTranslations('OwnerSettings');
  const router = useRouter();
  const id = useId();
  const initial = initialAccent && HEX6.test(initialAccent) ? initialAccent.toUpperCase() : '#71717A';
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(false);
  const [requestPending, setRequestPending] = useState(false);
  const pending = requestPending;
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const edited = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const endpoint = '/api/owner/settings/accent';

  // A saved page can refresh after the person has already chosen another colour.
  useEffect(() => { if (!edited.current) setValue(initial); }, [initial]);
  useEffect(() => {
    if (pending) return;
    submitting.current = false;
    if (saved || error) feedback.current?.focus();
  }, [saved, error, pending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setRequestPending(true);
    setError(null);
    setSaved(false);
    const normalized = value.trim().toUpperCase();
    if (!HEX6.test(normalized)) {
      setError('invalidHex');
      setRequestPending(false);
      return;
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accentColor: normalized }),
      });
      const result = await response.json().catch(() => null);
      if (response.status === 200 && typeof result?.source === 'string') {
        edited.current = false;
        setValue(result.source);
        setSaved(true);
        router.refresh();
      } else if (response.status === 400 && result?.error === 'invalid_hex') {
        setError('invalidHex');
      } else {
        setError(
          response.status === 401 ? 'unauthorized'
          : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'notFound'
          : response.status === 400 ? 'invalidRequest'
          : 'unavailable'
        );
      }
    } catch {
      setError('unavailable');
    } finally {
      setRequestPending(false);
    }
  }

  return (
    <form method="post" action={endpoint} onSubmit={submit} aria-busy={pending} className="mt-6 space-y-6">
      <noscript><p className="text-sm leading-6">{t('accentJavascriptRequired')}</p></noscript>
      {/* The colour input is the whole control: the server
          derives an accessible variant per theme, so there is nothing to type. */}
      <div className="flex items-center gap-3">
        <input
          id={`${id}-accent`} name="accentColor" type="color" value={value} disabled={pending}
          onChange={(e) => { edited.current = true; setValue(e.target.value.toUpperCase()); setSaved(false); setError(null); }}
          className="size-12 shrink-0 cursor-pointer rounded-md border border-zinc-500 bg-transparent p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
        />
        <label htmlFor={`${id}-accent`} className="text-sm font-medium">{t('accentLabel')}</label>
      </div>
      {error === 'invalidHex' && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('accentInvalidHex')}</p>}
      {error && error !== 'invalidHex' && (
        <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
          {error === 'unauthorized' && (
            <> <a href="/login" className="inline-flex min-h-11 touch-manipulation items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a></>
          )}
        </p>
      )}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('accentSaved')}</p>}
      <p role="status" className="sr-only">{pending ? t('accentSaving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">
        {t(pending ? 'accentSaving' : 'accentSave')}
      </button>
    </form>
  );
}
