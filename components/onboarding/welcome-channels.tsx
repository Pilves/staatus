'use client';

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { BellRinging, EnvelopeSimple, PaperPlaneTilt } from '@phosphor-icons/react/dist/ssr';
import { icon } from '../icon';
import { helpClass } from '../kit/form-kit';
import { enablePush, pushSupported } from '../notifications/push-device';
import type { WelcomeChannel } from '@/lib/notifications/preferences';
import motion from '@/components/auth/auth-motion.module.css';
import { TransitionShell } from '@/components/auth/transition-shell';

type Props = {
  email: string;
  /** Absent without a VAPID key pair: push is then not offered at all. */
  pushPublicKey?: string;
  telegramLinked: boolean;
  /** The server action: stores the matrix and leaves for the home. */
  choose: (channel: WelcomeChannel | null) => Promise<void>;
};

const LINK_POLL_MS = 3000;

const choiceClass = 'flex min-h-16 w-full touch-manipulation select-none items-center gap-4 rounded-md border border-zinc-500 px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-60';
const laterClass = 'inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-60';

/**
 * A person selects a channel before continuing. Push permission and Telegram
 * linking start only on Continue, never as a side effect of selecting a row.
 */
export function WelcomeChannels({ email, pushPublicKey, telegramLinked, choose }: Props) {
  const router = useRouter();
  const t = useTranslations('EmployeeWelcome');
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<WelcomeChannel | null>(null);
  const [selected, setSelected] = useState<WelcomeChannel | null>(null);
  const selectedRef = useRef<WelcomeChannel | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<'push' | 'pushDenied' | 'link' | 'save' | null>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const telegramLink = useRef<HTMLAnchorElement>(null);

  // Push needs a service worker and a permission prompt; a browser without
  // them (and the server render) gets the other two choices only.
  const pushOffered = useSyncExternalStore(() => () => {}, () => pushPublicKey !== undefined && pushSupported(), () => false);
  useEffect(() => { if (error) feedback.current?.focus(); }, [error]);
  useEffect(() => { if (link !== null) telegramLink.current?.focus(); }, [link]);

  const settle = (channel: WelcomeChannel | null) => startTransition(async () => {
    try {
      await choose(channel);
    } catch {
      setError('save');
      return;
    }
    router.replace('/employee');
  });

  // Waits for the bot to spend the deep link, then continues on its own.
  useEffect(() => {
    if (link === null) return;
    let live = true;
    const timer = setInterval(() => {
      void fetch('/api/user/notifications', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then((response) => (response.ok ? response.json() as Promise<{ settings?: { telegramLinked: boolean } }> : null))
        .catch(() => null)
        .then((result) => {
          if (!live || selectedRef.current !== 'telegram' || !result?.settings?.telegramLinked) return;
          live = false;
          clearInterval(timer);
          settle('telegram');
        });
    }, LINK_POLL_MS);
    return () => { live = false; clearInterval(timer); };
    // `settle` is stable enough: it only wraps the action prop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);

  async function push() {
    if (busy || pending || !pushPublicKey) return;
    setBusy('push');
    setError(null);
    try {
      if (await enablePush(pushPublicKey) === 'denied') setError('pushDenied');
      else settle('push');
    } catch {
      setError('push');
    } finally {
      setBusy(null);
    }
  }

  async function telegram() {
    if (busy || pending) return;
    if (telegramLinked) { settle('telegram'); return; }
    setBusy('telegram');
    setError(null);
    try {
      const response = await fetch('/api/user/notifications/telegram', {
        method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' },
      });
      const result = await response.json().catch(() => null) as { link?: { url: string } } | null;
      if (response.ok && result?.link) setLink(result.link.url);
      else setError('link');
    } catch {
      setError('link');
    } finally {
      setBusy(null);
    }
  }

  const iconProps = { size: 24, ...icon, className: 'shrink-0' } as const;
  const disabled = busy !== null || pending;
  function select(channel: WelcomeChannel) {
    selectedRef.current = channel;
    setSelected(channel);
    setError(null);
    if (channel !== 'telegram') setLink(null);
  }
  function continueWithSelection() {
    if (selected === 'push') void push();
    else if (selected === 'telegram') void telegram();
    else if (selected === 'email') settle('email');
  }
  const choice = (label: string, help: string) => (
    <span className="min-w-0">
      <span className="block text-base font-medium">{label}</span>
      <span className={`block ${helpClass}`}>{help}</span>
    </span>
  );

  return (
    <div className="space-y-6" aria-busy={disabled}>
      <noscript><p className={helpClass}>{t('javascriptRequired')}</p></noscript>
      <fieldset disabled={disabled}>
      <legend className="sr-only">{t('title')}</legend>
      <ul className="space-y-3">
        {pushOffered && <li>
          <label className={`${choiceClass} ${motion.press}`}>
            <input type="radio" name="channel" value="push" checked={selected === 'push'} onChange={() => select('push')} className="size-5 shrink-0 accent-accent" />
            <BellRinging {...iconProps} />{choice(t('push'), t('pushHelp'))}
          </label>
        </li>}
        <li>
          <label className={`${choiceClass} ${motion.press}`}>
              <input type="radio" name="channel" value="telegram" checked={selected === 'telegram'} onChange={() => select('telegram')} className="size-5 shrink-0 accent-accent" />
              <PaperPlaneTilt {...iconProps} />{choice(t('telegram'), t('telegramHelp'))}
          </label>
          <TransitionShell stage={link !== null && selected === 'telegram' ? 'link' : 'none'}>
          {link !== null && selected === 'telegram' && (
            <div className="space-y-3 rounded-md border border-zinc-500 px-4 py-3">
              <a ref={telegramLink} href={link} target="_blank" rel="noreferrer noopener" className={`inline-flex min-h-11 items-center text-base font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent ${motion.press}`}>
                {t('telegramOpen')} <span className="sr-only">{t('opensNewTab')}</span>
              </a>
              <p role="status" className={helpClass}>{t('telegramWaiting')}</p>
            </div>
          )}
          </TransitionShell>
        </li>
        <li>
          <label className={`${choiceClass} ${motion.press}`}>
            <input type="radio" name="channel" value="email" checked={selected === 'email'} onChange={() => select('email')} className="size-5 shrink-0 accent-accent" />
            <EnvelopeSimple {...iconProps} />{choice(t('email'), t('emailHelp', { email }))}
          </label>
        </li>
      </ul>
      </fieldset>
      <TransitionShell stage={error ?? (busy === 'push' ? 'push' : pending ? 'saving' : 'clear')}>
      <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} className={`${helpClass} outline-offset-4 empty:hidden`}>
        {error ? t(`error_${error}`) : (busy === 'push' || pending) && <><span className="sr-only">{t(busy === 'push' ? 'pushWorking' : 'saving')}</span><span aria-hidden="true" className={motion.waitOnly}>{t(busy === 'push' ? 'pushWorking' : 'saving')}</span></>}
      </p>
      </TransitionShell>
      <TransitionShell stage={selected && link === null ? 'continue' : 'none'}>
        {selected && link === null && <button type="button" onClick={continueWithSelection} disabled={disabled} className={`min-h-12 w-full rounded-md bg-accent px-4 font-medium text-[var(--on-accent)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-60 ${motion.press}`}>{t('continue')}</button>}
      </TransitionShell>
      <button type="button" onClick={() => { selectedRef.current = null; setLink(null); settle(null); }} disabled={disabled} className={`${laterClass} ${motion.press}`}>{t('later')}</button>
    </div>
  );
}
