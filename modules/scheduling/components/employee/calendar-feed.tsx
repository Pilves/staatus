'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CalendarPlus } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, fieldClass, helpClass, secondaryButtonClass } from '@/components/kit/form-kit';
import styles from './calendar-feed.module.css';

type Target = 'apple' | 'google' | 'outlook';

/** The server keeps a person's newest five (`LINKS_PER_PERSON` in server/calendar/feed.ts). */
const LINKS_PER_PERSON = 5;
const noSubscription = () => () => {};
/** Apple devices open `webcal://` in Calendar; everything else goes to Google's add-by-URL page. */
const readDevice = (): Target => (/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? 'apple' : 'google');

function subscribeUrl(target: Target, feed: string, name: string) {
  const webcal = feed.replace(/^https?:/, 'webcal:');
  if (target === 'apple') return webcal;
  if (target === 'google') return `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`;
  return `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(feed)}&name=${encodeURIComponent(name)}`;
}

/**
 * Add to my calendar (ADR 0031): one tap mints a private feed link and hands it
 * to the device's calendar app. Each tap is a new link, so a second device
 * never breaks the first; Turn off revokes them all. Show link keeps the link
 * it shows, which is client state.
 */
export function CalendarFeed({ activeLinks, calendarName }: { activeLinks: number; calendarName: string }) {
  const t = useTranslations('EmployeeCalendarFeed');
  const router = useRouter();
  const device = useSyncExternalStore(noSubscription, readDevice, () => 'google' as const);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'create' | 'revoke' | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const turnOffButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const linkLabel = useRef<HTMLLabelElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const focusOwner = useRef<HTMLElement | null>(null);
  const focusHeld = useRef(false);
  useEffect(() => {
    const track = (event: Event) => {
      if (event.type === 'focusin' && event.target === document.body) return;
      if (event.target !== focusOwner.current) focusHeld.current = false;
    };
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('focusin', track, true);
    return () => { document.removeEventListener('pointerdown', track, true); document.removeEventListener('focusin', track, true); };
  }, []);
  const beginFocus = (initiator: HTMLElement) => {
    focusOwner.current = document.activeElement === initiator ? initiator : null;
    focusHeld.current = focusOwner.current !== null;
  };
  const focusIsHere = () => document.hasFocus() && focusHeld.current && (document.activeElement === focusOwner.current || document.activeElement === document.body);
  // The count follows this component's own writes at once, and the server's
  // whenever a refresh brings a new one. Waiting on router.refresh alone kept
  // "N links are active" and Turn off on screen when the refresh did not land,
  // and an Add handed to the Calendar app (webcal:, the page stays) never
  // refreshed at all.
  const [count, setCount] = useState(activeLinks);
  const [serverCount, setServerCount] = useState(activeLinks);
  if (activeLinks !== serverCount) { setServerCount(activeLinks); setCount(activeLinks); }

  async function mint(initiator: HTMLElement): Promise<string | null> {
    beginFocus(initiator);
    setPending(true);
    setError(null);
    const response = await fetch('/api/employee/me/calendar-feed', { method: 'POST' }).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) as { token?: string } | null : null;
    if (!body?.token) {
      const focus = focusIsHere();
      flushSync(() => { setPending(false); setError('create'); });
      if (focus) errorMessage.current?.focus();
      return null;
    }
    setPending(false);
    setCount((links) => Math.min(links + 1, LINKS_PER_PERSON));
    router.refresh();
    return `${window.location.origin}/api/calendar/feed/${body.token}.ics`;
  }

  async function add(target: Target, initiator: HTMLElement) {
    const feed = await mint(initiator);
    if (feed) {
      const focus = focusIsHere();
      flushSync(() => setPending(false));
      if (focus && initiator.isConnected && !initiator.closest('[inert]') && initiator.getClientRects().length > 0) initiator.focus();
      window.location.assign(subscribeUrl(target, feed, calendarName));
    }
  }

  async function turnOff(initiator: HTMLElement) {
    beginFocus(initiator);
    setPending(true);
    setError(null);
    const response = await fetch('/api/employee/me/calendar-feed', { method: 'DELETE' }).catch(() => null);
    const focus = focusIsHere();
    flushSync(() => {
      setPending(false);
      setConfirming(false);
      if (!response?.ok) setError('revoke');
      else { setLink(null); setCount(0); }
    });
    if (focus) (response?.ok ? addButton.current : errorMessage.current)?.focus();
    if (!response?.ok) return;
    router.refresh();
  }

  return (
    <div className="space-y-4" aria-busy={pending}>
      <button ref={addButton} type="button" disabled={pending} aria-busy={pending} onClick={(event) => void add(device, event.currentTarget)} className={`${buttonClass} inline-flex items-center justify-center gap-2 sm:w-auto`}>
        <CalendarPlus size={20} {...icon} />{t('add')}
      </button>
      <p className={helpClass}>{t(device === 'apple' ? 'addHelpApple' : 'addHelpGoogle')}</p>

      <div className="space-y-3">
        <button type="button" aria-expanded={open} aria-controls="calendar-feed-options" onClick={() => setOpen(!open)} className="min-h-11 w-fit cursor-pointer rounded-sm py-2 text-sm underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{t('other')}</button>
        <div id="calendar-feed-options" className={styles.options} data-open={open} inert={!open} aria-hidden={!open}>
          <div className="mt-2 flex flex-wrap gap-3">
            {(['apple', 'google', 'outlook'] as const).map((target) => (
              <button key={target} type="button" disabled={pending} onClick={(event) => void add(target, event.currentTarget)} className={secondaryButtonClass}>{t(target)}</button>
            ))}
            <button type="button" disabled={pending} onClick={(event) => void mint(event.currentTarget).then((feed) => {
              const focus = !!feed && focusIsHere();
              flushSync(() => { setCopied(false); setLink(feed); });
              if (focus && open) linkLabel.current?.focus();
            })} className={secondaryButtonClass}>{t('showLink')}</button>
          </div>
          {open && link && (
            <div className="space-y-2">
              <label ref={linkLabel} tabIndex={-1} htmlFor="calendar-feed-link" className="block text-sm font-medium">{t('linkLabel')}</label>
              <input id="calendar-feed-link" readOnly value={link} onFocus={(event) => event.currentTarget.select()} className={fieldClass} />
              <button type="button" className={secondaryButtonClass}
                onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => setCopied(false))}>{t('copy')}</button>
              <p role="status" className={helpClass}>{copied ? t('copied') : ''}</p>
            </div>
          )}
        </div>
      </div>

      <p className={helpClass}>{t('refreshHelp')}</p>
      <p className={helpClass}>{t('privacyHelp')}</p>
      {error && <p ref={errorMessage} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(error === 'revoke' ? 'revokeFailed' : 'failed')}</p>}

      {count > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <p className="text-sm leading-6">{t('active', { count })}</p>
          {confirming ? (
            <>
              <button type="button" disabled={pending} onClick={(event) => void turnOff(event.currentTarget)} className={secondaryButtonClass}>{t('confirmTurnOff')}</button>
              <button ref={cancelButton} type="button" disabled={pending} onClick={() => { flushSync(() => setConfirming(false)); turnOffButton.current?.focus(); }} className={secondaryButtonClass}>{t('cancel')}</button>
            </>
          ) : (
            <button ref={turnOffButton} type="button" disabled={pending} onClick={() => { flushSync(() => setConfirming(true)); cancelButton.current?.focus(); }} className={secondaryButtonClass}>{t('turnOff')}</button>
          )}
        </div>
      )}
    </div>
  );
}
