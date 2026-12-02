'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { isReserved } from '@/lib/tenant/reserved';

export function workspaceLoginUrl(value: string, rootDomain: string): string | null {
  const subdomain = value.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain) || isReserved(subdomain)) return null;
  return `https://${subdomain}.${rootDomain}/login`;
}

export function WorkspaceLogin({ rootDomain }: { rootDomain: string }) {
  const t = useTranslations('PublicWorkspace');
  const [error, setError] = useState(false);

  return (
    <section id="sign-in" aria-labelledby="workspace-title" className="relative mx-auto max-w-7xl border-t border-zinc-300 bg-zinc-50 px-6 py-16 sm:px-8 dark:border-zinc-700 dark:bg-zinc-950">
      <div className="max-w-md">
        <h2 id="workspace-title" className="text-2xl font-medium tracking-tight">{t('title')}</h2>
        <p id="workspace-hint" className="mt-3 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('hint')}</p>
        <form action="#sign-in" className="mt-6" onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get('workspace');
          const url = workspaceLoginUrl(typeof value === 'string' ? value : '', rootDomain);
          if (!url) {
            setError(true);
            event.currentTarget.querySelector('input')?.focus();
            return;
          }
          window.location.href = url;
        }}>
          <label htmlFor="workspace" className="block text-sm font-medium">{t('label')}</label>
          <div className="mt-2 flex items-center gap-2">
            <input id="workspace" name="workspace" required maxLength={63} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby={error ? 'workspace-hint workspace-error' : 'workspace-hint'} aria-invalid={error || undefined} onChange={() => setError(false)} className="min-h-12 min-w-0 flex-1 rounded-md border border-zinc-500 bg-zinc-50 px-3 text-base outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent dark:bg-zinc-950" />
            <span className="text-sm text-zinc-600 dark:text-zinc-400">.{rootDomain}</span>
          </div>
          {error && <p id="workspace-error" role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{t('invalid')}</p>}
          <button className="mt-4 inline-flex min-h-12 items-center rounded-md bg-accent px-5 text-base font-medium text-[var(--on-accent)] outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent" type="submit">{t('continue')}</button>
        </form>
        <noscript><p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{t('noJavascript', { domain: rootDomain })}</p></noscript>
      </div>
    </section>
  );
}
