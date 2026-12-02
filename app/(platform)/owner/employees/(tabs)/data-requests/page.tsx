import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { ErasureActions } from '@/components/privacy/erasure-form';
import { LoadError } from '@/components/kit/load-error';
import { attendanceTimeZone } from '@/modules/attendance/server/page-read';
import { listEmployees } from '@/lib/people/employees';
import { requirePageAccess } from '@/lib/auth/page-access';
import { personName } from '@/lib/people/person-name';
import { listErasureRequests, ownerOnlySubjects } from '@/lib/gdpr/requests';
import { pageRead } from '@/lib/http/page-read';
import { dayFormat } from '@/lib/i18n/dates';
import { DAY_MS } from '@/lib/dates';

export async function generateMetadata() {
  const t = await getTranslations('Gdpr');
  return { title: t('pageTitle') };
}

// Article 17's own deadline (the project documentation §2.5); the 25-day
// alert is a separate, earlier warning to the platform and stays out of this
// display.
const DEADLINE_DAYS = 30;

export default async function OwnerGdprPage() {
  const page = await requirePageAccess(['owner', 'location_manager']);
  if (!page) return <AccessDenied />;
  const t = await getTranslations('Gdpr');
  const request = await pageRequest();
  const [requestsSettled, employeesSettled, zoneSettled, ownerOnlySettled] = await Promise.allSettled([
    listErasureRequests(request),
    listEmployees(request),
    attendanceTimeZone(request),
    ownerOnlySubjects(request),
  ]);
  const requestsRead = pageRead(requestsSettled);
  const employeesRead = pageRead(employeesSettled);
  if ('denied' in requestsRead || 'denied' in employeesRead) return <AccessDenied />;

  const requests = 'ok' in requestsRead ? requestsRead.ok.requests : null;
  const employees = 'ok' in employeesRead ? employeesRead.ok.employees : null;
  // A location manager erases only someone wholly at their locations;
  // the server refuses the rest, and this keeps Erase off the page for them.
  const ownerOnlyRead = pageRead(ownerOnlySettled);
  const ownerOnly = (employeeId: string) => 'ok' in ownerOnlyRead && ownerOnlyRead.ok.employeeIds.includes(employeeId);
  // A manager withdraws only a request they filed, for someone left to them.
  const mayWithdraw = (record: { employeeId: string; requestedByUserId: string | null }) =>
    page.role === 'owner' || (record.requestedByUserId === page.user.id && !ownerOnly(record.employeeId));
  // The 30-day clock is counted from these instants; the day shown is the tenant's.
  const locale = await getLocale();
  const day = dayFormat(locale, {
    day: 'numeric', month: 'short', year: 'numeric',
    timeZone: (zoneSettled.status === 'fulfilled' && zoneSettled.value) || 'UTC',
  });
  const date = (iso: string) => day.format(new Date(iso));
  const now = new Date().getTime();
  const daysLeft = (iso: string) => DEADLINE_DAYS - Math.floor((now - new Date(iso).getTime()) / DAY_MS);

  // Open requests carry the live legal deadline, so they lead, most urgent
  // first; fulfilled and withdrawn ones keep the query's reverse-chronological
  // order behind them (lib/gdpr/requests.ts orders by requestedAt desc).
  const open = requests?.filter((record) => !record.fulfilledAt && !record.withdrawnAt)
    .sort((a, b) => daysLeft(a.requestedAt) - daysLeft(b.requestedAt)) ?? [];
  const closed = requests?.filter((record) => record.fulfilledAt || record.withdrawnAt) ?? [];
  const sorted = [...open, ...closed];

  return (
    <>
      <h2 className="mt-8 text-xl font-medium">{t('title')}</h2>
      <p className="mt-3 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('description')} {t('howToRequest')}</p>

      <section aria-labelledby="erasure-list" className="mt-10">
        <h3 id="erasure-list" className="text-lg font-medium">{t('listTitle')}</h3>
        {!requests
          ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/employees/data-requests" />
          : requests.length === 0
            ? <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2"><p className="text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('empty')}</p><Link href="/owner/employees" className="inline-flex min-h-11 items-center underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('findPerson')}</Link></div>
            : (
              <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
                {sorted.map((record) => {
                  const subject = employees?.find((employee) => employee.id === record.employeeId);
                  const name = subject ? personName(subject, locale) : t('unknownPerson');
                  const isOpen = !record.fulfilledAt && !record.withdrawnAt;
                  const remaining = daysLeft(record.requestedAt);
                  return (
                    <li key={record.id} className="py-6">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <p className="text-base font-medium [overflow-wrap:anywhere]">{name}</p>
                        <span className="text-sm text-zinc-600 dark:text-zinc-400">
                          {record.fulfilledAt ? t('statusFulfilled') : record.withdrawnAt ? t('statusWithdrawn') : t('statusOpen')}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                        {t('requestedAt')} <span className="whitespace-nowrap">{date(record.requestedAt)}</span>
                        {record.fulfilledAt && <> · {t('fulfilledAt')} <span className="whitespace-nowrap">{date(record.fulfilledAt)}</span></>}
                        {record.withdrawnAt && <> · {t('withdrawnAt')} <span className="whitespace-nowrap">{date(record.withdrawnAt)}</span></>}
                      </p>
                      {isOpen && (
                        <p className={`mt-1 text-sm leading-6 ${remaining < 0 ? 'font-medium text-red-700 dark:text-red-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
                          {remaining < 0 ? t('overdue', { days: -remaining }) : t('daysLeft', { days: remaining })}
                        </p>
                      )}
                      {isOpen && ownerOnly(record.employeeId) && <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('ownerOnly')}</p>}
                      {isOpen && <div className="mt-4"><ErasureActions requestId={record.id} name={name} canErase={!ownerOnly(record.employeeId)} canWithdraw={mayWithdraw(record)} /></div>}
                    </li>
                  );
                })}
              </ul>
            )}
      </section>
    </>
  );
}
