'use client';

import { useSyncExternalStore } from 'react';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { deviceStorage, findSnapshot, parseSnapshot } from '@/lib/pwa/snapshot';
import { dayFormat } from '@/lib/i18n/dates';

const noSubscription = () => () => undefined;

/**
 * The offline page's shifts: whatever the employee home last left on this
 * device, with the time it was saved. Server render has no storage, so it
 * shows the empty line until the browser reads the snapshot.
 */
export function OfflineShifts({ tenant }: { tenant: string }) {
  const t = useTranslations('Offline');
  const portal = useTranslations('EmployeePortal');
  const locale = useLocale();
  const timeZone = useTimeZone();
  const raw = useSyncExternalStore(noSubscription, () => {
    try {
      const storage = deviceStorage();
      return storage ? findSnapshot(storage, tenant) : null;
    } catch {
      return null;
    }
  }, () => null);
  const snapshot = parseSnapshot(raw);

  if (!snapshot) return <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('nothingSaved')}</p>;

  const savedAt = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
    .format(new Date(snapshot.savedAt));
  const [next, ...later] = snapshot.shifts;
  return (
    <>
      <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">
        {t.rich('lastUpdated', { time: () => <time dateTime={snapshot.savedAt} className="tabular-nums">{savedAt}</time> })}
      </p>
      {!next
        ? <p className="mt-8 text-base leading-7 text-zinc-600 dark:text-zinc-400">{portal('empty')}</p>
        : (
          <section aria-labelledby="offline-next" className="mt-8">
            <h2 id="offline-next" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{portal('nextTitle')}</h2>
            <div className="mt-3 border-l-2 border-accent py-1 pl-5">
              <p className="font-mono text-3xl font-medium">{next.time}</p>
              <p className="mt-2 text-base">{next.day}</p>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{next.where}</p>
              <p className="mt-2 text-sm font-medium"><span className="sr-only">{portal('statusLabel')}: </span>{next.status}</p>
            </div>
          </section>
        )}
      {later.length > 0 && (
        <section aria-labelledby="offline-later" className="mt-10">
          <h2 id="offline-later" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{portal('laterTitle')}</h2>
          <ul className="mt-3 divide-y divide-zinc-300 dark:divide-zinc-700">
            {later.map((shift, index) => (
              <li key={index} className="py-5">
                <p className="font-mono text-base font-medium">{shift.time}</p>
                <p className="mt-1 text-base">{shift.day}</p>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{shift.where}</p>
                <p className="mt-2 text-sm font-medium"><span className="sr-only">{portal('statusLabel')}: </span>{shift.status}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
