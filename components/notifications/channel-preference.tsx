'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { helpClass, secondaryButtonClass } from '../kit/form-kit';

import { PushDevice } from './push-device';
import type { ChannelOutcomes } from '@/lib/notifications/channel-test';
import { notificationCategories, reminderLeads, type NotificationPreferences, type ReminderLead } from '@/lib/notifications/preferences';

type Channel = 'web' | 'telegram' | 'whatsapp' | 'email' | 'google_calendar';
type Settings = {
  channel: Channel;
  preferences: NotificationPreferences;
  shiftReminderMinutes: ReminderLead | null;
  email: string;
  telegramLinked: boolean;
  pushAvailable: boolean;
  status: 'ready' | 'pending_link' | 'coming_soon';
};

type TestChannel = 'email' | 'telegram' | 'push';
type TestFeedback = { channel: TestChannel; kind: 'queued' | 'pending_link' | 'rate_limited' | 'error' };

const linkClass = 'inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent';

/** `tasks`: whether this deployment offers Tasks; without it the Tasks row is not shown (its stored choice is kept). */
export function ChannelPreference({ pushPublicKey, tasks = false }: { pushPublicKey?: string; tasks?: boolean }) {
  const t = useTranslations('Notifications');
  const feedbackText = useTranslations('M18Preferences');
  const format = useFormatter();
  const id = useId();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [choice, setChoice] = useState<NotificationPreferences | null>(null);
  const [lead, setLead] = useState<ReminderLead | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [showConnecting, setShowConnecting] = useState(false);
  useEffect(() => {
    if (!connecting) { setShowConnecting(false); return; }
    const timer = setTimeout(() => setShowConnecting(true), 150);
    return () => clearTimeout(timer);
  }, [connecting]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<'save' | 'link' | null>(null);
  const [outcomes, setOutcomes] = useState<ChannelOutcomes>({});
  const [testing, setTesting] = useState<TestChannel | null>(null);
  const [testFeedback, setTestFeedback] = useState<TestFeedback | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const feedback = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let live = true;
    void fetch('/api/user/notifications', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() as Promise<{ settings: Settings }> : null))
      .catch(() => null)
      .then((result) => {
        if (!live) return;
        if (!result?.settings) { setLoadFailed(true); return; }
        setSettings(result.settings);
        setChoice(result.settings.preferences);
        setLead(result.settings.shiftReminderMinutes);
      });
    // The last delivery per channel; the matrix renders without it.
    void fetch('/api/employee/notifications/test', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() as Promise<{ outcomes: ChannelOutcomes }> : null))
      .catch(() => null)
      .then((result) => { if (live && result?.outcomes) setOutcomes(result.outcomes); });
    return () => { live = false; };
  }, [attempt]);

  const changed = settings !== null && (JSON.stringify(choice) !== JSON.stringify(settings.preferences) || lead !== settings.shiftReminderMinutes);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || connecting || !changed) return;
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch('/api/user/notifications', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: choice, shiftReminderMinutes: lead }),
      });
      const result = await response.json().catch(() => null) as { settings?: Settings } | null;
      if (response.ok && result?.settings) {
        setSettings(result.settings);
        setLead(result.settings.shiftReminderMinutes);
        setSaved(true);
      } else setError('save');
    } catch {
      setError('save');
    } finally {
      setPending(false);
    }
  }

  // Refresh the saved matrix after device actions without discarding unsaved edits.
  async function deviceUpdated(all: boolean) {
    const response = await fetch('/api/user/notifications', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('settings_refresh_failed');
    const { settings: next } = await response.json() as { settings: Settings };
    setChoice(current => current && Object.fromEntries(notificationCategories.map(category => {
      const edited = settings && JSON.stringify(current[category]) !== JSON.stringify(settings.preferences[category]);
      const channels = edited ? current[category] : next.preferences[category];
      return [category, all && !channels.includes('push') ? [...channels, 'push'] : channels];
    })) as NotificationPreferences);
    setSettings(next);
  }

  async function connect() {
    if (pending || connecting) return;
    setConnecting(true);
    setSaved(false);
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
      setConnecting(false);
    }
  }

  async function sendTest(channel: TestChannel) {
    if (pending || connecting || testing) return;
    setTesting(channel);
    setTestFeedback(null);
    try {
      const response = await fetch('/api/employee/notifications/test', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ channel }),
      });
      if (response.ok) {
        setOutcomes({ ...outcomes, [channel]: { status: 'queued', at: new Date().toISOString(), error: null } });
        setTestFeedback({ channel, kind: 'queued' });
      } else setTestFeedback({ channel, kind: response.status === 409 ? 'pending_link' : response.status === 429 ? 'rate_limited' : 'error' });
    } catch {
      setTestFeedback({ channel, kind: 'error' });
    } finally {
      setTesting(null);
    }
  }

  useEffect(() => {
    if (!pending && (saved || error)) feedback.current?.focus();
  }, [saved, error, pending]);

  function outcomeText(channel: 'email' | 'telegram' | 'push') {
    const outcome = outcomes[channel];
    if (!outcome) return t('outcomeNone');
    const at = format.dateTime(new Date(outcome.at), { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
    if (outcome.status === 'failed') return t('outcomeFailed', { at, reason: t(`error_${outcome.error ?? 'unknown'}`) });
    return t(outcome.status === 'sent' ? 'outcomeSent' : 'outcomeQueued', { at });
  }

  const heading = (
    <div>
      <h2 className="text-xl font-medium">{t('title')}</h2>
      <p className={`mt-2 ${helpClass}`}>{t(settings?.pushAvailable ? 'descriptionWithPush' : 'description')}</p>
    </div>
  );

  if (!settings || !choice) return (
    <div className="space-y-3" aria-busy={!loadFailed}>
      {heading}
      <noscript><p className={helpClass}>{t('javascriptRequired')}</p></noscript>
      <p role={loadFailed ? 'alert' : 'status'} className={helpClass}>
        {feedbackText(loadFailed ? 'notificationsLoadError' : 'notificationsLoading')}
      </p>
      {loadFailed && (
        <button type="button" className={secondaryButtonClass} onClick={() => { setLoadFailed(false); setAttempt((value) => value + 1); }}>
          {feedbackText('retry')}
        </button>
      )}
    </div>
  );

  return (
    <>
    <p role="status" className="sr-only">{connecting ? feedbackText('connecting') : ''}</p>
    <form onSubmit={save} aria-busy={pending || connecting} className="w-full space-y-4 text-left">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {heading}

      <p className={helpClass}>{t('emailHelp', { email: settings.email })}</p>
      <div className="divide-y divide-zinc-300 dark:divide-zinc-700">
        {notificationCategories.filter((category) => tasks || category !== 'tasks').map((category) => (
          <fieldset key={category} disabled={pending || connecting} className="py-3">
            <legend className="pt-3 text-base font-medium">{t(`category_${category}`)}</legend>
            <div className="flex flex-wrap gap-x-8">
              {(settings.pushAvailable ? ['email', 'telegram', 'push'] as const : ['email', 'telegram'] as const).map((channel) => (
                <label key={channel} htmlFor={`${id}-${category}-${channel}`} className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input type="checkbox" id={`${id}-${category}-${channel}`} checked={choice[category].includes(channel)}
                    onChange={(event) => { setChoice({ ...choice, [category]: event.target.checked
                      ? [...choice[category], channel] : choice[category].filter((value) => value !== channel) }); setSaved(false); setError(null); }}
                    className="size-5 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent" />
                  {t(channel)}
                </label>
              ))}
            </div>
            {category === 'reminders' && (
              <div className="mt-2 max-w-xs space-y-2">
                <label htmlFor={`${id}-reminder-lead`} className="block text-sm font-medium">{t('reminderLead')}</label>
                <select id={`${id}-reminder-lead`} value={lead ?? ''} onChange={(event) => { setLead(event.target.value === '' ? null : Number(event.target.value) as ReminderLead); setSaved(false); setError(null); }}
                  className="min-h-11 w-full rounded-md border border-zinc-500 bg-zinc-50 px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:bg-zinc-950">
                  <option value="">{t('reminderOff')}</option>
                  {reminderLeads.map((minutes) => <option key={minutes} value={minutes}>{t(`reminder_${minutes}`)}</option>)}
                </select>
              </div>
            )}
          </fieldset>
        ))}
      </div>

      <section aria-labelledby={`${id}-test`} aria-busy={testing !== null} className="space-y-3 rounded-md border border-zinc-500 p-4">
        <h3 id={`${id}-test`} className="text-base font-medium">{t('testTitle')}</h3>
        <p className={helpClass}>{t('testHelp')}</p>
        {(settings.pushAvailable ? ['email', 'telegram', 'push'] as const : ['email', 'telegram'] as const).map((channel) => (
          <div key={channel} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="min-w-20 text-sm font-medium">{t(channel)}</span>
            <span className={helpClass}>{outcomeText(channel)}</span>
            <button type="button" aria-label={`${t(testing === channel ? 'sendingTest' : 'sendTest')} · ${t(channel)}`} onClick={() => sendTest(channel)} disabled={pending || connecting || testing !== null} className={secondaryButtonClass}>
              {testing === channel ? t('sendingTest') : t('sendTest')}
            </button>
          </div>
        ))}
        <p role={testFeedback && testFeedback.kind !== 'queued' ? 'alert' : 'status'} className={helpClass}>
          {testFeedback?.kind === 'queued' ? t('testQueued') : testFeedback?.kind === 'rate_limited' ? t('testRateLimited')
            : testFeedback?.kind === 'error' ? t('testError') : testFeedback?.kind === 'pending_link' ? t(testFeedback.channel === 'push' ? 'pushPending' : 'telegramPending') : ''}
        </p>
      </section>

      {(Object.values(choice).some((channels) => channels.includes('telegram')) || (testFeedback?.kind === 'pending_link' && testFeedback.channel === 'telegram')) && (
        <div className="space-y-3 rounded-md border border-zinc-500 p-4">
          <p className={helpClass}>{settings.telegramLinked ? t('telegramLinked') : t('telegramPending')}</p>
          {!settings.telegramLinked && (link === null ? (
            <button type="button" onClick={connect} disabled={pending || connecting} className={secondaryButtonClass}>
              {connecting && showConnecting ? feedbackText('connecting') : t('telegramConnect')}
            </button>
          ) : (
            <>
              <a href={link} target="_blank" rel="noreferrer noopener" className={linkClass}>
                {t('telegramOpen')} <span className="sr-only">{t('opensNewTab')}</span>
              </a>
              <p className={helpClass}>{t('telegramLinkHelp')}</p>
            </>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" disabled={pending || connecting || !changed} className={secondaryButtonClass}>
          {pending ? t('saving') : t('save')}
        </button>
        <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} className={`${helpClass} outline-offset-4`}>
          {connecting ? '' : pending ? t('saving') : saved ? t('saved') : error === 'save' ? t('error')
            : error === 'link' ? t('telegramUnavailable') : changed ? feedbackText('unsaved') : ''}
        </p>
      </div>
    </form>
    {pushPublicKey && <PushDevice publicKey={pushPublicKey} preferences={settings.preferences} onPreferencesUpdated={deviceUpdated} />}
    </>
  );
}
