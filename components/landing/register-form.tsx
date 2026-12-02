'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import motion from '@/components/auth/auth-motion.module.css';
import { TransitionShell } from '@/components/auth/transition-shell';

type Status = 'idle' | 'pending' | 'success';
type ErrorKey = 'errorInvalid' | 'errorAddress' | 'errorRate' | 'errorUnavailable';
type Availability = 'idle' | 'checking' | 'available' | 'unavailable' | 'unknown';
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const inputClass =
  'min-h-12 w-full rounded-[6px] border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50';
const labelClass = 'block text-sm font-medium';

// `/register`'s form. Posts to /api/account-request; the address is checked
// as the visitor types, and success replaces the form with what happens next.
export function RegisterForm({ rootDomain, supportEmail, initialBusiness = '' }: { rootDomain: string; supportEmail: string; initialBusiness?: string }) {
  const t = useTranslations('Register');
  const locale = useLocale();
  const id = useId();
  const [status, setStatus] = useState<Status>('idle');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [subdomain, setSubdomain] = useState('');
  const [availability, setAvailability] = useState<Availability>('idle');
  const feedback = useRef<HTMLParagraphElement>(null);
  const pending = status === 'pending';

  useEffect(() => { setReady(true); }, []);

  useEffect(() => {
    if (error || status === 'success') feedback.current?.focus();
  }, [error, status]);

  // Debounced; the latest answer wins because an older one is aborted.
  useEffect(() => {
    if (!subdomain) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      if (!label.test(subdomain)) { setAvailability('unavailable'); return; }
      setAvailability('checking');
      try {
        const response = await fetch(`/api/account-request/availability?subdomain=${encodeURIComponent(subdomain)}`, { signal: controller.signal });
        const result = await response.json().catch(() => null);
        setAvailability(response.ok && typeof result?.available === 'boolean' ? (result.available ? 'available' : 'unavailable') : 'unknown');
      } catch {
        if (!controller.signal.aborted) setAvailability('unknown');
      }
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [subdomain]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setError(null);
    setStatus('pending');
    try {
      const response = await fetch('/api/account-request', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          business: data.get('business'),
          email: data.get('email'),
          subdomain,
          website: data.get('website') || undefined,
          locale,
        }),
      });
      if (response.status === 202) {
        setStatus('success');
        return;
      }
      if (response.status === 409) setAvailability('unavailable');
      setError(response.status === 409 ? 'errorAddress' : response.status === 429 ? 'errorRate' : response.status === 400 ? 'errorInvalid' : 'errorUnavailable');
    } catch {
      setError('errorUnavailable');
    }
    setStatus('idle');
  }

  if (status === 'success') {
    return (
      <TransitionShell stage="success"><p ref={feedback} tabIndex={-1} role="status" className="rounded-[6px] border border-accent p-5 text-base leading-7 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
        <span className="block font-medium">{t('successTitle')}</span>
        <span className="mt-2 block text-zinc-600 dark:text-zinc-400">{t('successBody')}</span>
      </p></TransitionShell>
    );
  }

  return (
    <TransitionShell stage="form">
      <form method="post" onSubmit={submit} className="space-y-6">
        <div className="space-y-2">
          <label htmlFor={`${id}-business`} className={labelClass}>{t('business')}</label>
          <input id={`${id}-business`} name="business" type="text" defaultValue={initialBusiness} required pattern=".*\S.*" maxLength={200} autoComplete="organization" disabled={pending} className={inputClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-email`} className={labelClass}>{t('email')}</label>
          <input id={`${id}-email`} name="email" type="email" required maxLength={320} autoComplete="email" inputMode="email" disabled={pending} className={inputClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-subdomain`} className={labelClass}>{t('address')}</label>
          <div className="flex items-center gap-2">
            <input id={`${id}-subdomain`} name="subdomain" type="text" required maxLength={63} autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={subdomain} aria-describedby={`${id}-subdomain-help ${id}-subdomain-status`} disabled={pending} className={inputClass}
              onChange={(event) => { const next = event.target.value.trim().toLowerCase(); setSubdomain(next); setAvailability(next ? 'checking' : 'idle'); }} />
            <span className="shrink-0 text-base text-zinc-600 dark:text-zinc-400">.{rootDomain}</span>
          </div>
          <p id={`${id}-subdomain-help`} className="text-sm text-zinc-600 dark:text-zinc-400">{t('addressHelp')}</p>
          <div id={`${id}-subdomain-status`} aria-live="polite" className={`min-h-6 text-sm ${availability === 'unavailable' ? 'text-red-700 dark:text-red-300' : 'text-zinc-700 dark:text-zinc-300'}`}>
            <TransitionShell stage={availability}>
            {availability === 'idle' ? '' : availability === 'checking' ? <span className={motion.waitOnly}>{t('address_checking', { address: `${subdomain}.${rootDomain}` })}</span> : t(`address_${availability}`, { address: `${subdomain}.${rootDomain}` })}
            </TransitionShell>
          </div>
        </div>
        {/* Honeypot: hidden from people and assistive tech, filled only by bots. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label htmlFor={`${id}-website`}>Website</label>
          <input id={`${id}-website`} name="website" type="text" tabIndex={-1} autoComplete="off" />
        </div>
        <TransitionShell stage={error ?? 'clear'}>{error ? (
          <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 outline-none dark:text-red-300">
            {t(error, { email: supportEmail })}
          </p>
        ) : null}</TransitionShell>
        <p role="status" className="sr-only">{pending ? t('pending') : ''}</p>
        <button
          type="submit"
          disabled={!ready || pending || availability === 'unavailable'}
          aria-busy={pending}
          aria-label={t('submit')}
          className={`inline-flex min-h-12 w-full touch-manipulation items-center justify-center rounded-md bg-accent px-5 text-base font-medium text-[var(--on-accent)] outline-offset-4 hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto ${motion.press}`}
        >
          {pending ? <span aria-hidden="true" className={motion.waitSwap}><span className={motion.waitInitial}>{t('submit')}</span><span className={motion.waitIndicator}>{t('pending')}</span></span> : t('submit')}
        </button>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('privacy')}</p>
      </form>
      {/* The form cannot send without hydration; say where to write instead. */}
      <noscript>
        <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{t('noJavascript', { email: supportEmail })}</p>
      </noscript>
    </TransitionShell>
  );
}
