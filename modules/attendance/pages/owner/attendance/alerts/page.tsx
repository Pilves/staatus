import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { AlertSettingsForm } from '@/modules/attendance/components/alert-settings-form';
import { readAlertSettings } from '@/modules/attendance/server/alert-settings';
import { pageRead } from '@/lib/http/page-read';

export async function generateMetadata() {
  const t = await getTranslations('OwnerAttendanceAlerts');
  return { title: t('pageTitle') };
}

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * Attendance → Alerts (attendance spec §3b.6): each location the
 * caller holds, with its five switches. Linked only from the day view, like
 * Tips; an owner sees every location, a manager their own.
 */
export default async function OwnerAttendanceAlertsPage() {
  const t = await getTranslations('OwnerAttendanceAlerts');
  const request = await pageRequest();
  const [settled] = await Promise.allSettled([readAlertSettings(request)]);
  const read = pageRead(settled, { moduleId: 'attendance' });
  if ('denied' in read) return <AccessDenied />;
  const locations = 'ok' in read ? read.ok.locations : null;

  return (
    <main>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <p className="mt-3 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('description')}</p>
      <p className="mt-4"><Link href="/owner/attendance" className={linkClass}>{t('dayLink')}</Link></p>

      {!locations
        ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/attendance/alerts" />
        : locations.length === 0
          ? <p className="mt-10 text-base leading-7">{t('noLocations')}</p>
          : (
            // Locations side by side on a wide screen, so four of them are two rows, not four.
            <div className="lg:grid lg:grid-cols-2 lg:gap-x-12">
              {locations.map((place) => (
                <section key={place.locationId} aria-labelledby={`alerts-${place.locationId}`}
                  className="mt-8 min-w-0 border-t border-zinc-300 pt-6 dark:border-zinc-700">
                  <h2 id={`alerts-${place.locationId}`} className="mb-4 text-lg font-medium [overflow-wrap:anywhere]">{place.name}</h2>
                  <AlertSettingsForm locationId={place.locationId} initial={place.settings} />
                </section>
              ))}
            </div>
          )}
    </main>
  );
}
