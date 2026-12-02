import motion from '@/modules/scheduling/components/employee/employee-actions.module.css';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { CalendarCheck, CalendarSlash } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { Panel } from '@/components/kit/panel';
import { LoadError } from '@/components/kit/load-error';
import { secondaryButtonClass } from '@/components/kit/form-styles';
import { pageRead } from '@/lib/http/page-read';
import { readMyAvailability } from '@/modules/scheduling/server/employee-availability';
import { AvailabilityForm, RemoveAvailabilityButton } from '@/modules/scheduling/components/employee/availability-form';
import { dayFormat } from '@/lib/i18n/dates';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeAvailability');
  return { title: t('pageTitle') };
}

/**
 * The employee's own availability and unavailability, by day or by hour.
 * `?add=available` / `?add=unavailable` opens the editor in
 * that mode; the list below is what the next Generate will be told.
 */
export default async function EmployeeAvailabilityPage() {
  const t = await getTranslations('EmployeeAvailability');
  const locale = await getLocale();
  const read = pageRead((await Promise.allSettled([readMyAvailability(await pageRequest())]))[0], { moduleId: 'scheduling' });
  if ('denied' in read) return <AccessDenied />;
  const data = 'ok' in read ? read.ok.availability : null;
  const day = dayFormat(locale, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <main data-requests-stage>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>

      {!data
        ? <LoadError message={t('loadError')} reload={t('reload')} path="/employee/availability" />
        : (
          <>
            <div className="mt-8 flex flex-wrap gap-3">
              {(['available', 'unavailable'] as const).map((mode) => (
                <Link key={mode} href={`/employee/availability?add=${mode}`} scroll={false}
                  className={`${secondaryButtonClass} inline-flex items-center gap-2 text-base`}>
                  {mode === 'available' ? <CalendarCheck size={18} {...icon} /> : <CalendarSlash size={18} {...icon} />}
                  {t(mode === 'available' ? 'addAvailable' : 'addUnavailable')}
                </Link>
              ))}
            </div>
            {(['available', 'unavailable'] as const).map((mode) => (
              <Panel key={mode} title={t(mode === 'available' ? 'addAvailable' : 'addUnavailable')} param="add" paramValue={mode}>
                <AvailabilityForm available={mode === 'available'} today={data.today} lastDay={data.lastDay} marked={data.entries.map((entry) => entry.date)} />
              </Panel>
            ))}

            <section aria-labelledby="weekly-availability" className="mt-10">
              <h2 id="weekly-availability" className="text-lg font-medium">{t('weeklyTitle')}</h2>
              {data.weekly.length === 0 ? <p className="mt-3">{t('weeklyEmpty')}</p> : <table className="mt-3 text-sm">
                <tbody>{data.weekly.map((entry, index) => <tr key={index}>
                  <th scope="row" className="py-1 pr-4 text-left font-normal">{new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + entry.weekday)))}</th>
                  <td className="py-1 tabular-nums">{entry.startTime}–{entry.endTime}{entry.kind === 'soft' && <span className="ml-2 text-zinc-600 dark:text-zinc-400">{t('weeklyPreferred')}</span>}</td>
                </tr>)}</tbody>
              </table>}
            </section>
            <section aria-labelledby="my-availability" className="mt-10">
              <h2 id="my-availability" className="text-lg font-medium">{t('listTitle')}</h2>
              {data.entries.length === 0
                ? <p className="mt-3 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('empty')}</p>
                : (
                  <ul className="mt-3 divide-y divide-zinc-300 dark:divide-zinc-700">
                    {data.entries.map((entry) => {
                      const date = day.format(new Date(`${entry.date}T00:00:00Z`));
                      const when = entry.startTime ? `${entry.startTime}–${entry.endTime}` : t('allDay');
                      const what = t(entry.available ? 'available' : 'unavailable');
                      return (
                        <li key={entry.id} className={`${motion.row} flex items-center justify-between gap-4 py-4`}>
                          <div>
                            <p className="text-base">{date}</p>
                            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                              <span className="font-medium text-zinc-950 dark:text-zinc-50">{what}</span> · <span className="tabular-nums">{when}</span>
                            </p>
                          </div>
                          <RemoveAvailabilityButton id={entry.id} label={`${date} ${what} ${when}`} />
                        </li>
                      );
                    })}
                  </ul>
                )}
            </section>
          </>
        )}
    </main>
  );
}
