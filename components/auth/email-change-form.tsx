'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { resetTokenFromFragment } from '@/lib/auth/form';
import { AuthHeading } from './auth-heading';

type Problem = 'passwordRequired' | 'passwordError' | 'taken' | 'rateLimited' | 'unavailable';

const inputClass = 'min-h-12 w-full rounded-[6px] border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50';
const linkClass = 'inline-flex min-h-11 items-center rounded-[6px] text-sm text-zinc-700 underline decoration-accent underline-offset-4 touch-manipulation focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent dark:text-zinc-300';
const primaryClass = 'inline-flex min-h-12 w-full touch-manipulation select-none items-center justify-center rounded-[6px] bg-accent px-4 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait';
const errorClass = 'text-sm leading-6 text-red-700 dark:text-red-300';

/**
 * Confirms an admin-requested sign-in address change (ADR 0052). The token
 * stays in the fragment and is dropped from the address bar on first read, as
 * on the reset and invitation pages. The page first shows the address the link
 * would set, so a forwarded link for a mistyped address is seen before any
 * password is typed; then it asks for the current password, which proves the
 * person at the new address holds the account.
 */
export function EmailChangeForm({ heading }: { heading: { title: string; description: string } }) {
  const t = useTranslations('EmailChangeConfirm');
  const auth = useTranslations('Auth');
  const id = useId();
  const [state, setState] = useState<'reading' | 'unread' | 'ready' | 'pending' | 'done' | 'invalid'>('reading');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [address, setAddress] = useState('');
  const token = useRef<string | null>(null);
  const captured = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const pending = state === 'pending';

  useEffect(() => {
    // Keep the first capture through StrictMode's repeated effect setup.
    if (captured.current) return;
    captured.current = true;
    token.current = resetTokenFromFragment(window.location.hash);
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    if (token.current) void readAddress();
    else setState('invalid');
  }, []);

  async function readAddress() {
    setState('reading');
    setProblem(null);
    try {
      const response = await fetch('/api/auth/confirm-email/address', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.current }),
      });
      const result = await response.json().catch(() => null) as { email?: unknown; error?: unknown } | null;
      if (response.status === 200 && typeof result?.email === 'string') {
        setAddress(result.email);
        setState('ready');
        return;
      }
      if (response.status === 400 && result?.error === 'invalid_link') {
        token.current = null;
        setState('invalid');
        return;
      }
      setProblem(response.status === 429 ? 'rateLimited' : 'unavailable');
    } catch {
      setProblem('unavailable');
    }
    // Without the address shown, the password is not asked for.
    setState('unread');
  }

  useEffect(() => {
    if (problem === 'passwordRequired' || problem === 'passwordError') password.current?.focus();
    else if (problem || state === 'done' || state === 'invalid') feedback.current?.focus();
  }, [problem, state]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state !== 'ready' || !token.current) return;
    const value = password.current?.value ?? '';
    if (!value) { setProblem('passwordRequired'); return; }
    setProblem(null);
    setState('pending');
    try {
      const response = await fetch('/api/auth/confirm-email', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.current, password: value }),
      });
      const result = await response.json().catch(() => null) as { ok?: unknown; error?: unknown } | null;
      if (response.status === 200 && result?.ok === true) {
        token.current = null;
        setState('done');
        return;
      }
      if (response.status === 400 && result?.error === 'invalid_link') {
        token.current = null;
        setState('invalid');
        return;
      }
      setProblem(result?.error === 'invalid_credentials' ? 'passwordError' : result?.error === 'email_taken' ? 'taken'
        : response.status === 429 ? 'rateLimited' : 'unavailable');
    } catch {
      setProblem('unavailable');
    }
    setState('ready');
  }

  if (state === 'invalid') {
    return (
      <>
        <AuthHeading title={t('invalidTitle')} />
        <div className="mt-4 space-y-4">
          <p ref={feedback} tabIndex={-1} role="alert" className="leading-7 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('invalid')}</p>
          <a href="/login" className={linkClass}>{auth('signIn')}</a>
        </div>
      </>
    );
  }

  if (state === 'done') {
    return (
      <div className="space-y-5">
        <AuthHeading title={heading.title} />
        <p ref={feedback} tabIndex={-1} role="status" className="leading-7 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('complete')}</p>
        <a href="/login" className={primaryClass}>{auth('signIn')}</a>
      </div>
    );
  }

  const fieldProblem = problem === 'passwordRequired' || problem === 'passwordError';
  if (state === 'reading' || state === 'unread') {
    return (
      <>
        <AuthHeading title={heading.title} description={heading.description} />
        {state === 'reading' ? <p role="status" className="text-sm leading-6">{auth('formNotReady')}</p> : (
          <div className="space-y-4">
            <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>{auth(problem ?? 'unavailable')}</p>
            <button type="button" onClick={() => void readAddress()} className={primaryClass}>{t('retry')}</button>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <AuthHeading title={heading.title} description={heading.description} />
      <div className="mb-8 space-y-1">
        <p className="text-sm leading-6">{t('destination')}</p>
        <p className="text-lg font-medium [overflow-wrap:anywhere]">{address}</p>
        <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('destinationCheck')}</p>
      </div>
      <form method="post" action="/api/auth/confirm-email" onSubmit={submit} noValidate aria-busy={pending} className="space-y-6">
        <noscript><p className="text-sm leading-6">{auth('javascriptRequired')}</p></noscript>
        <div className="space-y-2">
          <label htmlFor={`${id}-password`} className="block text-sm font-medium">{t('password')}</label>
          <input
            ref={password} id={`${id}-password`} name="password" type="password" required autoComplete="current-password"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" disabled={pending}
            aria-invalid={fieldProblem} aria-describedby={fieldProblem ? `${id}-password-error` : undefined} className={inputClass}
          />
          {fieldProblem && <p id={`${id}-password-error`} role="alert" className={errorClass}>{problem === 'passwordRequired' ? auth('passwordRequired') : t('passwordError')}</p>}
        </div>
        {problem && !fieldProblem && (
          <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>
            {problem === 'taken' ? t('taken') : auth(problem)}
          </p>
        )}
        <p role="status" className="sr-only">{pending ? auth('working') : ''}</p>
        <button type="submit" disabled={state !== 'ready'} aria-busy={pending} className={primaryClass}>
          {pending ? auth('working') : t('confirm')}
        </button>
      </form>
    </>
  );
}
