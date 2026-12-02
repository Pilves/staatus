import { getLocale, getTranslations } from 'next-intl/server';
import { dayFormat } from '@/lib/i18n/dates';
import type { AccessChange, AccessLevel } from '@/lib/people/managers';

type Option = { id: string; name: string };

/**
 * Who changed a person's access, from what to what, and when, on
 * the person page's Access section, for the owner only and newest first.
 * Nothing shows before the first change: the status line above already states
 * the current level.
 */
export async function AccessHistory({ changes, locations, timeZone }: {
  changes: AccessChange[];
  locations: Option[] | null;
  timeZone: string;
}) {
  if (changes.length === 0) return null;
  const t = await getTranslations('OwnerManagers');
  const tp = await getTranslations('OwnerEmployees');
  const when = dayFormat(await getLocale(), {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
  });
  const level = (role: AccessLevel | null, ids: string[]) => {
    if (!role) return t('noAccess');
    const named = (locations ?? []).filter((item) => ids.includes(item.id)).map((item) => item.name);
    return role === 'location_manager' && named.length > 0
      ? t('historyLevelAt', { level: t(role), locations: named.join(', ') })
      : t(role);
  };

  return (
    <div className="mt-6 border-t border-zinc-200 pt-6 dark:border-zinc-800">
      <h3 className="text-base font-medium">{t('historyTitle')}</h3>
      <ol className="mt-2 space-y-1 text-sm leading-6 [overflow-wrap:anywhere]">
        {changes.map((change) => {
          const values = {
            date: when.format(new Date(change.changedAt)),
            from: level(change.previousRole, change.previousLocationIds),
            to: level(change.role, change.locationIds),
          };
          const by = change.changedBy;
          return (
            <li key={change.id}>
              {by ? t('historyEntry', { ...values, by: 'email' in by ? by.email : tp('fullName', by) }) : t('historyEntrySelf', values)}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
