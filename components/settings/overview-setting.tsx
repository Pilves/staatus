'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { buttonClass } from '@/components/kit/form-styles';

export function OverviewSetting({ initial }: { initial: boolean }) {
  const t = useTranslations('OwnerOverview');
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === 'saving') return;
    setState('saving');
    try {
      const response = await fetch('/api/owner/settings/overview', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overviewEnabled: enabled }),
      });
      if (!response.ok) { setState('failed'); return; }
      setSaved(enabled);
      setState('saved');
      router.refresh();
    } catch { setState('failed'); }
  }
  return <form onSubmit={submit} aria-busy={state === 'saving'} className="space-y-3 py-4">
    <label className="flex min-h-11 cursor-pointer items-start gap-3">
      <input type="checkbox" checked={enabled} disabled={state === 'saving'} onChange={event => { setEnabled(event.target.checked); setState('idle'); }} className="mt-1 size-4 shrink-0 accent-[var(--accent)]" />
      <span><span className="block text-base font-medium">{t('label')}</span><span className="block text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('help')}</span></span>
    </label>
    {state === 'failed' && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t('failed')}</p>}
    <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{state === 'saved' ? t('saved') : state === 'saving' ? t('saving') : ''}</p>
    <button type="submit" disabled={state === 'saving' || enabled === saved} aria-busy={state === 'saving'} className={buttonClass}>{t(state === 'saving' ? 'saving' : 'save')}</button>
  </form>;
}
