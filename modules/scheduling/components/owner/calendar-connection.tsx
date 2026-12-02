import { CalendarSetupRefresh } from './calendar-setup-refresh';
import { CalendarResult } from './calendar-result';
import { getLocale, getTranslations } from 'next-intl/server';
import { calendarOAuthConfig } from '@/lib/calendar/oauth';
import { ownerAccess, type OwnerRequest } from '../../server/access';
import { connectionSummary } from '../../server/calendar/connection';
import { buttonClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { formatMoment } from '@/lib/i18n/dates';

const syncPillClass = {
  sync_ready: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  sync_syncing: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  sync_failed: 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
} as const;
/** The location's sync state at a glance (QA 2026-10-07 P1); a failure outranks a run still going. */
function SyncPill({ state, label }: { state: keyof typeof syncPillClass; label: (key: keyof typeof syncPillClass) => string }) {
  return <span className={`ml-2 inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-medium ${syncPillClass[state]}`}>{label(state)}</span>;
}

export async function CalendarConnection({ request, result }: { request: OwnerRequest; result?: string }) {
  const access = await ownerAccess(request);
  if ('error' in access) return null;
  const t = await getTranslations('CalendarConnect');
  if (!calendarOAuthConfig()) return <section id="setup-calendar" aria-labelledby="calendar-connect-title">
    <h2 id="calendar-connect-title" className="text-xl font-medium">{t('title')}</h2>
    <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('description')}</p>
    <div className="mt-6 rounded-lg border border-zinc-300 p-5 dark:border-zinc-700">
      <h3 className="font-medium">{t('notConfigured')}</h3>
      <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('notConfiguredHelp')}</p>
    </div>
  </section>;
  const locale = await getLocale();
  const summary = await connectionSummary(access.businessId).catch(() => null);
  const preparing = summary?.locations.some((l) => l.status === 'queued' || l.status === 'creating') ?? false;
  // A reconnect reuses the calendars, so "being prepared" is only true while one is still queued.
  const message = result === 'connected' && summary && summary.locations.length > 0 && !preparing ? 'reconnected' : result;
  return <section id="setup-calendar" className="min-w-0" aria-labelledby="calendar-connect-title">
    <h2 id="calendar-connect-title" className="text-xl font-medium">{t('title')}</h2>
    <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('description')}</p>
    <CalendarResult className="mt-3 text-sm" once={result === 'connected' || result === 'disconnected' || result === 'syncRetried'}
      message={message && ['connected', 'reconnected', 'disconnected', 'failed', 'differentAccount', 'syncRetried'].includes(message) ? t(message) : undefined} />
    <CalendarSetupRefresh label={t('refresh')} pending={preparing || (summary?.locations.some((l) => l.syncing) ?? false)} />
    {summary === null ? <p role="alert" className="mt-3 text-sm">{t('loadFailed')}</p> : <>
      {summary.connection && <p className="mt-3 text-sm">{t('account', { email: summary.connection.email })} · {t(`status_${summary.connection.status}`)}</p>}
      {summary.connection?.status !== 'connected' && <>
        <p className="mt-3 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('permissions')}</p>
        <form action="/api/owner/calendar/connect" method="post" className="mt-4"><button className={buttonClass}>{t(summary.connection ? 'reconnect' : 'connect')}</button></form>
      </>}
      {summary.connection?.status === 'connected' && summary.locations.some((l) => l.status === 'failed') && <form action="/api/owner/calendar/retry" method="post" className="mt-4"><button className={secondaryButtonClass}>{t('retrySetup')}</button></form>}
      {summary.locations.length > 0 && <ul className="mt-4 space-y-2 text-sm">{summary.locations.map((location) => <li key={location.name}>
        {location.name} · {t(`location_${location.status}`)}
        {location.status === 'ready' && <SyncPill state={location.syncFailed ? 'sync_failed' : location.syncing ? 'sync_syncing' : 'sync_ready'} label={t} />}
        {location.lastSyncedAt && <span> · {t('lastSynced', { date: formatMoment(locale, new Date(location.lastSyncedAt), summary.timeZone) })}</span>}
        {location.syncFailed && <>
          <span className="ml-3">{t('syncFailed')}</span>
          <form action="/api/owner/calendar/retry-sync" method="post" className="ml-3 inline-block">
            <input type="hidden" name="locationId" value={location.id} />
            <button className={secondaryButtonClass}>{t('retrySync')}</button>
          </form>
        </>}
        {location.status === 'ready' && !location.lastSyncedAt && <span> · {t('awaitingSync')}</span>}
        {location.calendarId && <a href={`https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(location.calendarId)}`} target="_blank" rel="noreferrer" className="ml-3 inline-flex min-h-11 items-center underline underline-offset-4">{t('open')}</a>}
      </li>)}</ul>}
      {summary.connection?.status === 'connected' && <div className="mt-8 border-t border-zinc-300 pt-4 dark:border-zinc-700">
        <h3 className="font-medium">{t('disconnect')}</h3>
        <p className="mt-1 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('disconnectHelp')}</p>
        {/* Two steps without JavaScript: the disclosure holds the confirming button. */}
        <details className="mt-3">
          <summary className={secondaryButtonClass}>{t('disconnect')}</summary>
          <form action="/api/owner/calendar/disconnect" method="post" className="mt-3"><button className={secondaryButtonClass}>{t('confirmDisconnect')}</button></form>
        </details>
      </div>}
    </>}
  </section>;
}
