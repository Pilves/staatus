'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { resetTokenFromFragment } from '@/lib/auth/form';
import { AuthHeading } from './auth-heading';
import motion from './auth-motion.module.css';
import { TransitionShell } from './transition-shell';

type State = 'checking' | 'unchecked' | 'ready' | 'pending' | 'sent' | 'invalid';
type Problem = 'invalidFields' | 'full' | 'rateLimited' | 'joinUnavailable';

const inputClass = 'min-h-12 w-full rounded-[6px] border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50';
const primaryClass = 'inline-flex min-h-12 w-full touch-manipulation select-none items-center justify-center rounded-[6px] bg-accent px-4 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait';
const helpClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';
const errorClass = 'text-sm leading-6 text-red-700 dark:text-red-300';
const resultClass = 'leading-7 text-zinc-700 focus:outline-none dark:text-zinc-300';

/**
 * Asking to join a business through its join link (ADR 0060). The
 * token stays in the fragment and leaves the address bar on first read, as on
 * the invitation and reset pages. The link is checked before anything is
 * typed; sending writes a request the owner approves, and nothing else: no
 * account and no access, so there is no password here. Approval mails the
 * ordinary invitation, which is where the sign-in is set up.
 */
export function JoinForm({ business, days }: { business: string; days: number }) {
  const t = useTranslations('JoinLink');
  const auth = useTranslations('Auth');
  const id = useId();
  const [state, setState] = useState<State>('checking');
  const [hydrated, setHydrated] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [sentTo, setSentTo] = useState('');
  const token = useRef<string | null>(null);
  const captured = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const pending = state === 'pending';

  useEffect(() => {
    // Keep the first capture through StrictMode's repeated effect setup.
    if (captured.current) return;
    captured.current = true;
    setHydrated(true);
    token.current = resetTokenFromFragment(window.location.hash);
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    if (token.current) void check();
    else setState('invalid');
  }, []);

  useEffect(() => {
    if (problem || state === 'sent' || state === 'invalid') feedback.current?.focus();
  }, [problem, state]);

  async function check() {
    setState('checking');
    setProblem(null);
    try {
      const response = await fetch('/api/auth/join/check', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.current }),
      });
      if (response.status === 200) return setState('ready');
      if (response.status === 400) return setState('invalid');
      setProblem(response.status === 429 ? 'rateLimited' : 'joinUnavailable');
    } catch {
      setProblem('joinUnavailable');
    }
    setState('unchecked');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state !== 'ready' || !token.current) return;
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    const person = { firstName: text('firstName'), lastName: text('lastName'), email: text('email') };
    setProblem(null);
    setState('pending');
    try {
      const response = await fetch('/api/auth/join', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.current, ...person }),
      });
      const result = await response.json().catch(() => null) as { error?: unknown } | null;
      if (response.status === 202) {
        token.current = null;
        setSentTo(person.email);
        return setState('sent');
      }
      if (result?.error === 'invalid_link') {
        token.current = null;
        return setState('invalid');
      }
      setProblem(result?.error === 'invalid_request' ? 'invalidFields' : result?.error === 'join_full' ? 'full'
        : response.status === 429 ? 'rateLimited' : 'joinUnavailable');
    } catch {
      setProblem('joinUnavailable');
    }
    setState('ready');
  }

  if (state === 'invalid') {
    return (
      <TransitionShell stage="invalid">
        <AuthHeading title={t('invalidTitle')} />
        <p ref={feedback} tabIndex={-1} role="alert" className={`mt-4 ${resultClass}`}>{t('invalid', { business })}</p>
        <a href="/login" className={`mt-4 inline-flex min-h-11 items-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent ${motion.press}`}>{auth('backToLogin')}</a>
      </TransitionShell>
    );
  }

  if (state === 'sent') {
    return (
      <TransitionShell stage="sent">
        <AuthHeading title={t('sentTitle')} />
        <p ref={feedback} tabIndex={-1} role="status" className={`mt-4 [overflow-wrap:anywhere] ${resultClass}`}>{t('sent', { business, email: sentTo })}</p>
      </TransitionShell>
    );
  }

  const heading = <AuthHeading title={t('joinTitle', { business })} description={t('joinDescription', { business })} />;
  if (state === 'checking' || state === 'unchecked') {
    return (
      <TransitionShell stage={state}>
        {heading}
        {state === 'checking' ? (hydrated
          ? <p role="status" className={`text-sm leading-6 ${motion.waitOnly}`}>{t('checking')}</p>
          : <p className="text-sm leading-6">{auth('javascriptRequired')}</p>) : (
          <div className="space-y-4">
            <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>{t(problem ?? 'joinUnavailable')}</p>
            <button type="button" onClick={() => void check()} className={`${primaryClass} ${motion.press}`}>{t('retry')}</button>
          </div>
        )}
      </TransitionShell>
    );
  }

  return (
    <TransitionShell stage="form">
      {heading}
      <form onSubmit={submit} aria-busy={pending} className="space-y-6">
        <noscript><p className="text-sm leading-6">{auth('javascriptRequired')}</p></noscript>
        <div className="space-y-2">
          <label htmlFor={`${id}-first`} className="block text-sm font-medium">{t('firstName')}</label>
          <input id={`${id}-first`} name="firstName" required maxLength={100} autoComplete="given-name" disabled={pending} className={inputClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-last`} className="block text-sm font-medium">{t('lastName')}</label>
          <input id={`${id}-last`} name="lastName" required maxLength={100} autoComplete="family-name" disabled={pending} className={inputClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-email`} className="block text-sm font-medium">{t('email')}</label>
          <input id={`${id}-email`} name="email" type="email" required maxLength={320} autoComplete="email"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={pending}
            aria-describedby={`${id}-email-help`} className={inputClass} />
          <p id={`${id}-email-help`} className={helpClass}>{t('emailHelp')}</p>
        </div>
        <p className={helpClass}>{t('privacy', { business, days })}</p>
        <TransitionShell stage={problem ?? 'clear'}>{problem && <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>{t(problem, { business })}</p>}</TransitionShell>
        <p role="status" className="sr-only">{pending ? auth('working') : ''}</p>
        <button type="submit" disabled={pending} aria-busy={pending} aria-label={t('submit')} className={`${primaryClass} ${motion.press}`}>
          {pending ? <span aria-hidden="true" className={motion.waitSwap}><span className={motion.waitInitial}>{t('submit')}</span><span className={motion.waitIndicator}>{auth('working')}</span></span> : t('submit')}
        </button>
      </form>
    </TransitionShell>
  );
}
