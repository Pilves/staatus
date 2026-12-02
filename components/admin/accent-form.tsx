'use client';

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type FormError = 'invalidHex' | 'unauthorized' | 'forbidden' | 'notFound' | 'invalidRequest' | 'unavailable';

// Native #RRGGBB check; the server rejects everything the shared derivation
// flags malformed (`lib/theme/accent.ts` — parseHex).
const HEX6 = /^#[0-9a-fA-F]{6}$/;

export function AccentForm({ businessId, initialAccent }: { businessId: string; initialAccent: string | null }) {
  const t = useTranslations('AdminAccent');
  const router = useRouter();
  const id = useId();
  const initial = initialAccent && HEX6.test(initialAccent) ? initialAccent.toUpperCase() : '#71717A';
  const [value, setValue] = useState(initial);
  // The native picker shows black for anything that is not #RRGGBB, so while
  // the text is mid-edit or wrong it keeps the last colour that was valid.
  const [swatch, setSwatch] = useState(initial);
  const [saved, setSaved] = useState(false);
  const [requestPending, setRequestPending] = useState(false);
  const [refreshPending, startRefresh] = useTransition();
  const pending = requestPending || refreshPending;
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const endpoint = `/api/admin/businesses/${businessId}/accent`;

  useEffect(() => {
    setValue(initial);
    setSwatch(initial);
  }, [initial]);
  useEffect(() => {
    if (pending) return;
    submitting.current = false;
    if (saved || error) feedback.current?.focus();
  }, [saved, error, pending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || refreshPending) return;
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
      if (response.status === 200 && result?.business?.id === businessId && typeof result?.accent?.source === 'string') {
        setValue(result.accent.source);
        setSwatch(result.accent.source);
        setSaved(true);
        startRefresh(() => router.refresh());
      } else if (response.status === 400 && result?.error === 'invalid_hex') {
        setError('invalidHex');
      } else {
        setError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : response.status === 404 ? 'notFound' : response.status === 400 ? 'invalidRequest' : 'unavailable');
      }
    } catch {
      setError('unavailable');
    } finally {
      setRequestPending(false);
    }
  }

  return (
    <form method="post" action={endpoint} onSubmit={submit} aria-busy={pending} className="mt-6 space-y-6">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="space-y-2">
        <label htmlFor={`${id}-accent`} className="block text-sm font-medium">{t('label')}</label>
        <div className="flex flex-wrap items-center gap-3">
          {/* Native color picker (Section 2.3): a familiar simple control. */}
          <input
            id={`${id}-accent-picker`} name="accentPicker" type="color" value={swatch} disabled={pending}
            aria-label={t('pickerLabel')}
            onChange={(event) => {
              setValue(event.target.value.toUpperCase());
              setSwatch(event.target.value.toUpperCase());
              setSaved(false);
              setError(null);
            }}
            className="size-12 shrink-0 cursor-pointer rounded-md border border-zinc-500 bg-transparent p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
          />
          <input
            id={`${id}-accent`} name="accentColor" type="text" required maxLength={7}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            inputMode="text" enterKeyHint="go" disabled={pending} value={value}
            aria-invalid={error === 'invalidHex'}
            aria-describedby={`${id}-help${error === 'invalidHex' ? ` ${id}-error` : ''}`}
            onChange={(event) => {
              setValue(event.target.value);
              if (HEX6.test(event.target.value.trim())) setSwatch(event.target.value.trim().toUpperCase());
              setSaved(false);
              setError(null);
            }}
            className="min-h-12 w-40 rounded-md border border-zinc-500 aria-[invalid=true]:border-red-700 dark:aria-[invalid=true]:border-red-300 bg-zinc-50 px-3 py-2 text-base font-mono uppercase text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50"
          />
        </div>
        <p id={`${id}-help`} className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('help')}</p>
        {error === 'invalidHex' && <p id={`${id}-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('invalidHex')}</p>}
      </div>
      {error && error !== 'invalidHex' && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}{error === 'unauthorized' && <> <a href="/login" className="inline-flex min-h-11 touch-manipulation items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a></>}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('saved')}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(pending ? 'saving' : 'save')}</button>
    </form>
  );
}
