import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { CopyAddress } from '@/components/landing/copy-address';
import { dayFormat } from '@/lib/i18n/dates';
import type { AgentGrantSummary } from '@/lib/auth/agent-token';
import { ConnectedAppRevoke } from './connected-app-revoke';

const mutedClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';

/**
 * Me → AI apps (ADR 0069): the address to add as a connector in Claude or
 * ChatGPT, and every app the person connected, each with Disconnect.
 * Server-rendered; the copy button and the disconnect menus are the leaves.
 */
export async function ConnectedApps({ endpoint, grants }: { endpoint: string; grants: AgentGrantSummary[] }) {
  const t = await getTranslations('EmployeeAgents');
  const at = dayFormat(await getLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: await getTimeZone() });
  const day = (value: string) => at.format(new Date(value));

  return (
    <>
      <h2 id="ai-apps" className="text-xl font-medium">{t('title')}</h2>
      <p className={`mt-2 max-w-prose ${mutedClass}`}>{t('description')}</p>
      <ol className="mt-6 max-w-prose list-decimal space-y-2 pl-5 text-base leading-7">
        <li>{t('stepAdd')}</li>
        <li>{t('stepSignIn')}</li>
        <li>{t('stepAsk')}</li>
      </ol>
      <p className="mt-4 rounded-md border border-zinc-200 bg-zinc-100 p-3 font-mono text-sm [overflow-wrap:anywhere] dark:border-zinc-800 dark:bg-zinc-900">{endpoint}</p>
      <div className="mt-1"><CopyAddress address={endpoint} label={t('copy')} copied={t('copied')} error={t('copyError')} /></div>

      <div className="mt-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="text-lg font-medium">{t('connected')}</h3>
        {grants.length > 1 && <ConnectedAppRevoke endpoint="/api/employee/me/agents" label={t('allActions')} question={t('revokeAllQuestion')} action={t('revokeAll')} />}
      </div>
      {grants.length === 0 ? <p className={`mt-2 ${mutedClass}`}>{t('none')}</p> : (
        <ul className="mt-2">
          {grants.map((grant) => (
            <li key={grant.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-zinc-200 py-4 last:border-0 dark:border-zinc-800">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="text-base font-medium leading-7">{grant.clientName}</p>
                <p className={mutedClass}>{grant.scopes.includes('employee:write') ? t('canAct') : t('canRead')}</p>
                <p className={mutedClass}>
                  {[t('connectedOn', { date: day(grant.createdAt) }), grant.lastUsedAt ? t('lastUsed', { date: day(grant.lastUsedAt) }) : t('neverUsed')].join(' · ')}
                </p>
              </div>
              <ConnectedAppRevoke endpoint={`/api/employee/me/agents/${grant.id}`} label={t('rowActions', { name: grant.clientName })}
                question={t('revokeQuestion', { name: grant.clientName })} action={t('revoke')} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
