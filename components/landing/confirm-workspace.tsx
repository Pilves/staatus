'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { localePath } from '@/lib/site';

type ErrorKey = 'invalidLink' | 'wrongPassword' | 'errorAddress' | 'errorRate' | 'errorUnavailable' | 'passwordLength';

export function ConfirmWorkspace({ rootDomain, supportEmail }: { rootDomain: string; supportEmail: string }) {
  const t = useTranslations('Register');
  const locale = useLocale() === 'et' ? 'et' : 'en';
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ErrorKey>();
  const [login, setLogin] = useState<URL>();
  const submitting = useRef(false);
  const loaded = useRef(false);
  const result = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const url = new URL(window.location.href);
    const value = new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
    if (/^[A-Za-z0-9_-]{43}$/.test(value)) setToken(value);
    else setError('invalidLink');
    if (url.hash) {
      url.hash = '';
      window.history.replaceState(window.history.state, '', url.href);
    }
  }, []);
  useEffect(() => { if (login || error) result.current?.focus(); }, [login, error]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || submitting.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') ?? '');
    if (Array.from(password).length < 12 || new TextEncoder().encode(password).length > 72) {
      setError('passwordLength');
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(undefined);
    try {
      const response = await fetch('/api/account-request/confirm', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, password, privacyAccepted: fields.get('privacy') === 'on' }),
      });
      const body = await response.json();
      if (response.status === 201 && typeof body.subdomain === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(body.subdomain)) {
        const url = new URL('/login', window.location.origin);
        url.hostname = `${body.subdomain}.${rootDomain}`;
        form.reset();
        setToken('');
        setLogin(url);
      } else if (response.status === 429) setError('errorRate');
      else if (body.error === 'invalid_credentials') setError('wrongPassword');
      else if (body.error === 'subdomain_unavailable') setError('errorAddress');
      else if (body.error === 'invalid_link') setError('invalidLink');
      else setError('errorUnavailable');
    } catch { setError('errorUnavailable'); }
    finally { submitting.current = false; setPending(false); }
  }

  if (login) return <div className="space-y-4">
    <p ref={result} tabIndex={-1} role="status">{t('workspaceReady', { address: login.hostname })}</p>
    <a className="inline-flex min-h-12 items-center rounded-md bg-accent px-5 font-medium text-[var(--on-accent)]" href={login.href}>{t('signIn')}</a>
  </div>;

  const terminal = error === 'invalidLink' || error === 'errorAddress';
  return <form method="post" onSubmit={submit} className="space-y-5">
    {error && <p ref={result} tabIndex={-1} role="alert" className="text-sm text-red-700 dark:text-red-300">{t(error, { email: supportEmail })}</p>}
    {terminal ? <a href={localePath('/register', locale)} className="inline-flex min-h-11 items-center underline">{t('restart')}</a> : <>
      <label className="block space-y-2"><span className="block text-sm font-medium">{t('password')}</span>
        <input type="password" name="password" required minLength={12} autoComplete="new-password" disabled={!token || pending} aria-describedby="signup-password-help"
          className="min-h-12 w-full rounded-md border border-zinc-500 bg-transparent px-3 text-base" />
      </label>
      <p className="text-sm" id="signup-password-help">{t('passwordHelp')}</p>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" name="privacy" required disabled={!token || pending} className="size-5" />
        <span>{t('privacyConsent')} <a href={localePath('/privacy', locale)} target="_blank" rel="noreferrer" className="underline">{t('privacyLink')}</a></span>
      </label>
      <button type="submit" disabled={!token || pending} aria-busy={pending}
        className="min-h-12 rounded-md bg-accent px-5 text-base font-medium text-[var(--on-accent)] disabled:opacity-60">
        {t(pending ? 'creating' : 'create')}
      </button>
      <noscript><p>{t('noJavascript', { email: supportEmail })}</p></noscript>
    </>}
  </form>;
}
