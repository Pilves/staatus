'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notificationCategories, type NotificationPreferences } from '@/lib/notifications/preferences';
import { useDelayedPending } from '@/components/kit/use-delayed-pending';
import { helpClass, secondaryButtonClass } from '../kit/form-kit';

type State = 'loading' | 'unsupported' | 'denied' | 'off' | 'on';
type Feedback = 'testSent' | 'notRegistered' | 'error' | null;

const API = '/api/user/notifications/push';

function applicationServerKey(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

const supported = () => typeof window !== 'undefined'
  && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return registration ? registration.pushManager.getSubscription() : null;
}

async function send(path: string, method: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Whether this browser can take a push subscription at all. */
export const pushSupported = supported;

/**
 * Asks for permission, registers the worker and stores this browser's
 * subscription; shared with the welcome screen. Throws when the
 * subscription could not be stored.
 */
export async function enablePush(publicKey: string): Promise<'on' | 'denied'> {
  if (await Notification.requestPermission() !== 'granted') return 'denied';
  const registration = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription()
    ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(publicKey) });
  const response = await send(API, 'POST', subscription.toJSON());
  if (!response.ok) throw new Error('subscribe_failed');
  return 'on';
}

/** "Push on this device": this browser's subscription, and a test. */
export function PushDevice({ publicKey, preferences, onPreferencesUpdated }: { publicKey: string; preferences: NotificationPreferences; onPreferencesUpdated: (all: boolean) => Promise<void> }) {
  const t = useTranslations('PushDevice');
  const notifications = useTranslations('Notifications');
  const selected = notificationCategories.filter(category => preferences[category].includes('push'));
  const [state, setState] = useState<State>('loading');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const checking = state === 'loading';
  const showChecking = useDelayedPending(checking);
  const showWorking = useDelayedPending(busy);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const message = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    void (async (): Promise<State> => {
      if (!supported()) return 'unsupported';
      if (Notification.permission === 'denied') return 'denied';
      return (await currentSubscription()) ? 'on' : 'off';
    })().catch((): State => 'off').then(setState);
  }, []);

  useEffect(() => { if (feedback) message.current?.focus(); }, [feedback]);

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try { await action(); } catch { setFeedback('error'); } finally { inFlight.current = false; setBusy(false); }
  }

  const enable = () => run(async () => { const result = await enablePush(publicKey); setState(result); if (result === 'on') await onPreferencesUpdated(false); });

  const useAll = () => run(async () => {
    const response = await send(`${API}/all`, 'POST', {});
    if (!response.ok) throw new Error('push_all_failed');
    await onPreferencesUpdated(true);
  });

  const disable = () => run(async () => {
    const subscription = await currentSubscription();
    if (subscription) {
      const response = await send(API, 'DELETE', { endpoint: subscription.endpoint });
      if (!response.ok) throw new Error('unsubscribe_failed');
      await subscription.unsubscribe();
    }
    setState('off');
  });

  const test = () => run(async () => {
    const subscription = await currentSubscription();
    const response = subscription ? await send(`${API}/test`, 'POST', { endpoint: subscription.endpoint }) : null;
    if (response?.ok) { setFeedback('testSent'); return; }
    if (response && response.status !== 404) throw new Error('test_failed');
    await subscription?.unsubscribe();
    setState('off');
    setFeedback('notRegistered');
  });

  const status = state === 'loading' ? t('loading') : state === 'unsupported' ? t('unsupported')
    : state === 'denied' ? t('denied') : state === 'on' ? t('on') : t('off');

  return (<>
    <p role="status" className="sr-only">{busy ? t('working') : checking ? t('loading') : ''}</p>
    <section aria-labelledby="push-device" aria-busy={busy || checking} className="mt-8 space-y-3 border-t border-zinc-200 pt-6 dark:border-zinc-800">
      <h3 id="push-device" className="text-base font-medium">{t('title')}</h3>
      <p className={helpClass}>{t('description')}</p>
      <p role="status" aria-hidden={checking || undefined} className={helpClass}>{checking && !showChecking ? '' : status}</p>
      <p className={helpClass}>{selected.length ? t('categories', { categories: selected.map(category => notifications(`category_${category}`)).join(', ') }) : t('noCategories')}</p>
      {selected.length === 0 && <button type="button" onClick={useAll} disabled={busy} className={secondaryButtonClass}>{t('useAll')}</button>}
      {(state === 'on' || state === 'off' || state === 'denied') && (
        <div className="flex flex-wrap gap-3">
          {state === 'on' ? (
            <>
              <button type="button" onClick={disable} disabled={busy} className={secondaryButtonClass}>{t('disable')}</button>
              <button type="button" onClick={test} disabled={busy} className={secondaryButtonClass}>{t('test')}</button>
            </>
          ) : (
            <button type="button" onClick={enable} disabled={busy} className={secondaryButtonClass}>{t('enable')}</button>
          )}
        </div>
      )}
      <p ref={message} tabIndex={-1} aria-hidden={busy || undefined} role={feedback === 'error' || feedback === 'notRegistered' ? 'alert' : 'status'} className={`${helpClass} outline-offset-4`}>
        {showWorking ? t('working') : feedback ? t(feedback) : ''}
      </p>
    </section>
  </>);
}
