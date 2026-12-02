'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Panel, usePanelPending } from '@/components/kit/panel';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass } from '../kit/form-kit';

/** The link's state as People reads it, its date already in the business's words and zone. */
export type JoinLinkView = { until: string; expired: boolean } | null;

/**
 * "Invite by link" (ADR 0060): turn the business's join link on,
 * reset it or turn it off. The server keeps only the token's digest, so the
 * link itself is shown once, right after it is made, and a lost link is
 * replaced by resetting it.
 */
export function JoinLinkPanel({ link }: { link: JoinLinkView }) {
  const t = useTranslations('JoinLink');
  return (
    // On a phone the trigger is hidden and People's ⋯ menu opens the panel through `?join=1`.
    <Panel title={t('title')} trigger={t('open')} triggerClassName={`${secondaryButtonClass} max-sm:hidden`} param="join">
      <JoinLinkControls link={link} />
    </Panel>
  );
}

function JoinLinkControls({ link }: { link: JoinLinkView }) {
  const t = useTranslations('JoinLink');
  const router = useRouter();
  const id = useId();
  const setPanelPending = usePanelPending();
  const [made, setMade] = useState<string | null>(null);
  const [asking, setAsking] = useState<'reset' | 'off' | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const live = link !== null && !link.expired;

  async function call(method: 'POST' | 'DELETE') {
    setPending(true);
    setPanelPending(true);
    setFailed(false);
    setCopied(false);
    setAsking(null);
    try {
      const response = await fetch('/api/owner/join-link', { method, credentials: 'same-origin' });
      const result = await response.json().catch(() => null) as { link?: { token?: unknown } } | null;
      if (!response.ok) throw new Error('refused');
      const token = result?.link?.token;
      // The fragment keeps the token out of every request line and server log.
      setMade(method === 'POST' && typeof token === 'string' ? `${window.location.origin}/join#token=${token}` : null);
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
      setPanelPending(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard permission: select it so the owner copies it themself.
      field.current?.select();
    }
  }

  return (
    <div className="space-y-6">
      <p className="max-w-prose text-base leading-7">{t('intro')}</p>
      {made ? (
        <div className="space-y-2">
          <label htmlFor={`${id}-link`} className={labelClass}>{t('linkLabel')}</label>
          <input ref={field} id={`${id}-link`} readOnly value={made} className={fieldClass}
            aria-describedby={`${id}-once`} onFocus={(event) => event.currentTarget.select()} />
          <p id={`${id}-once`} className={helpClass}>{t('shownOnce')}</p>
          <button type="button" className={secondaryButtonClass}
            onClick={() => void copy(made)}>
            {t('copy')}
          </button>
          <p role="status" className={helpClass}>{copied ? t('copied') : ''}</p>
        </div>
      ) : null}
      <p className="text-base leading-7">
        {!link ? t('off') : link.expired ? t('expired', { until: link.until }) : t('active', { until: link.until })}
      </p>
      {asking ? (
        <div role="group" aria-labelledby={`${id}-question`} className="space-y-3">
          <p id={`${id}-question`} className="text-base leading-7">{t(asking === 'reset' ? 'resetQuestion' : 'turnOffQuestion')}</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending} className={buttonClass} onClick={() => void call(asking === 'reset' ? 'POST' : 'DELETE')}>
              {t(asking === 'reset' ? 'reset' : 'turnOff')}
            </button>
            <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => setAsking(null)}>{t('cancel')}</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          {live ? (
            <>
              <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => setAsking('reset')}>{t('reset')}</button>
              <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => setAsking('off')}>{t('turnOff')}</button>
            </>
          ) : (
            <button type="button" disabled={pending} aria-busy={pending} className={buttonClass} onClick={() => void call('POST')}>
              {pending ? t('working') : t('create')}
            </button>
          )}
        </div>
      )}
      {failed && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('linkError')}</p>}
    </div>
  );
}
