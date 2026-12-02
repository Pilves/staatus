import { moduleAvailable } from '@/lib/modules/availability';
import { apiTokenScopes } from '@/lib/auth/api-token-scopes';
import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { dayFormat } from '@/lib/i18n/dates';
import { Panel } from '@/components/kit/panel';
import { LoadError } from '@/components/kit/load-error';
import { ApiTokenForm } from './api-token-form';
import { ApiTokenRevoke } from './api-token-revoke';
import type { ApiTokenSummary } from '@/lib/auth/api-token';

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const mutedClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';

/**
 * Settings "API & agents": the owner's tokens, each with its name,
 * public prefix, scopes, last use and expiry, a Revoke that asks inside the
 * row's menu, and a Create panel. Server-rendered; the form and the revoke
 * menu are the two client leaves. `tokens` is null when the read failed.
 */
export async function ApiTokensSection({ tokens, reloadPath }: { tokens: ApiTokenSummary[] | null; reloadPath: string }) {
  const t = await getTranslations('ApiTokens');
  const at = dayFormat(await getLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: await getTimeZone() });
  const day = (value: string) => at.format(new Date(value));

  return (
    <section aria-labelledby="setup-api" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id="setup-api" className="text-xl font-medium">{t('title')}</h2>
        <Panel title={t('create')} trigger={t('create')} triggerClassName={linkClass} param="add" paramValue="token">
          <ApiTokenForm availableScopes={apiTokenScopes.filter(scope => !scope.startsWith('tasks:') || moduleAvailable('tasks'))} />
        </Panel>
      </div>
      <p className={`mt-2 max-w-prose ${mutedClass}`}>{t('description')}</p>
      <div className="mt-6">
        {tokens === null ? <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} />
          : tokens.length === 0 ? <p className={mutedClass}>{t('none')}</p> : (
            <ul>
              {tokens.map((token) => (
                <li key={token.id} className="grid gap-2 border-b border-zinc-200 py-4 last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center dark:border-zinc-800">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <p className="text-base font-medium leading-7">
                      {token.name} <span className="font-mono text-sm text-zinc-600 dark:text-zinc-400">olek_{token.prefix}…</span>
                    </p>
                    <p className={mutedClass}>{token.scopes.join(' · ')}</p>
                    <p className={mutedClass}>
                      {[
                        t(token.status),
                        token.lastUsedAt ? t('lastUsed', { date: day(token.lastUsedAt) }) : t('neverUsed'),
                        token.expiresAt ? t('expires', { date: day(token.expiresAt) }) : t('noExpiry'),
                      ].join(' · ')}
                    </p>
                  </div>
                  {token.status === 'active' && <ApiTokenRevoke id={token.id} name={token.name} />}
                </li>
              ))}
            </ul>
          )}
      </div>
    </section>
  );
}
