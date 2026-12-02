import type { ReactNode } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { getTranslations } from 'next-intl/server';
import { getClockedIn } from '@/modules/attendance/server/manager-read';
import { LoadError } from '@/components/kit/load-error';
import { pageRead } from '@/lib/http/page-read';

/**
 * "Clocked in now" on the manager dashboard. Renders nothing at all
 * when the tenant has not enabled Time and Attendance: a disabled module is not
 * a state the manager can act on, so it gets no heading either.
 *
 * `wrap` is the dashboard's own `Section`, passed in so this file renders the
 * heading only when there is a section to head.
 */
export async function ClockedIn({ wrap, showLocation }: { wrap: (children: ReactNode) => ReactNode; showLocation: boolean }) {
  const t = await getTranslations('ManagerDashboard');
  const request = await pageRequest();
  const read = pageRead((await Promise.allSettled([getClockedIn(request)]))[0]);
  if ('denied' in read || 'unavailable' in read) return null;
  if ('failed' in read) return wrap(<LoadError message={t('clockedInError')} reload={t('reload')} path="/manager" />);
  if (!read.ok.enabled) return null;

  const { people } = read.ok;
  // "Now" is a row block: nobody at work is not news on a
  // surface that lists the day's shifts right below, so it renders nothing.
  if (people.length === 0) return null;
  return wrap(
    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
      {people.map((person) => (
        <li key={person.entryId} className="flex flex-wrap items-baseline gap-x-3 py-2 text-base leading-7">
          <span className="[overflow-wrap:anywhere]">{person.name}</span>
          <span className="text-sm tabular-nums whitespace-nowrap">{t('clockedInSince', { time: person.since })}</span>
          {showLocation && <span className="text-sm text-zinc-600 dark:text-zinc-400">{person.locationName}</span>}
        </li>
      ))}
    </ul>,
  );
}
