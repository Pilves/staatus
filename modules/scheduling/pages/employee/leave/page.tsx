import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { AirplaneTilt, CheckCircle, XCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { EmptyState } from '@/components/employee/empty-state';
import { DaysOff } from '@/modules/scheduling/components/employee/days-off';
import { CancelLeaveButton, LeaveForm } from '@/modules/scheduling/components/employee/leave-form';
import { Panel } from '@/components/kit/panel';
import { buttonClass } from '@/components/kit/form-kit';
import { LoadError } from '@/components/kit/load-error';
import { formatDateRange } from '@/lib/i18n/dates';
import { readMyDaysOff } from '@/modules/scheduling/server/employee-days-off';
import { employeeOnboarding } from '@/lib/onboarding/facts';
import { listMyLeaveRequests } from '@/modules/scheduling/server/leave';
import { pageRead } from '@/lib/http/page-read';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeLeave');
  return { title: t('pageTitle') };
}

export default async function EmployeeLeavePage() {
  const t = await getTranslations('EmployeeLeave');
  const off = await getTranslations('EmployeeDaysOff');
  const locale = await getLocale();
  const request = await pageRequest();
  const [[settled, daysOffSettled], onboarding] = await Promise.all([
    Promise.allSettled([listMyLeaveRequests(request), readMyDaysOff(request)]),
    employeeOnboarding(request),
  ]);
  const onboard = await getTranslations('Onboarding');
  const read = pageRead(settled, { moduleId: 'scheduling' });
  if ('denied' in read) return <AccessDenied />;
  const requests = 'ok' in read ? read.ok.requests : null;
  const daysOffRead = pageRead(daysOffSettled, { moduleId: 'scheduling' });
  const daysOff = 'ok' in daysOffRead ? daysOffRead.ok.daysOff : null;

  return (
    <main>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <p className="mt-3 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('description')}</p>

      {/* Days-off strip */}
      <section aria-labelledby="days-off" className="mt-10">
        <h2 id="days-off" className="text-lg font-medium">{off('title')}</h2>
        <p className="mt-1 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{off('description')}</p>
        {daysOff
          ? <DaysOff data={daysOff} locale={locale} />
          : <LoadError message={off('loadError')} reload={off('reload')} path="/employee/leave" />}
      </section>

      {!requests
        ? <LoadError message={t('loadError')} reload={t('reload')} path="/employee/leave" />
        : requests.length === 0
          // Nothing asked for yet: the form is the page.
          ? (
            <>
              <EmptyState icon={<AirplaneTilt {...icon} />} text={onboarding?.firstRun ? onboard('leaveFirst') : t('emptyHistory')} />
              <section aria-labelledby="request-leave" className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
                <h2 id="request-leave" className="mb-6 text-lg font-medium">{t('createTitle')}</h2>
                <LeaveForm />
              </section>
            </>
          )
          : (
            <>
              <div className="mt-8">
                <Panel title={t('createTitle')} trigger={t('createTitle')} triggerClassName={buttonClass}>
                  <LeaveForm inPanel />
                </Panel>
              </div>
              <section aria-labelledby="my-leave" className="mt-10">
                <h2 id="my-leave" className="text-lg font-medium">{t('listTitle')}</h2>
                <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
                  {requests.map((record) => (
                    <li key={record.id} className="py-6">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <p className="text-base font-medium tabular-nums">{formatDateRange(locale, record.startDate, record.endDate)}</p>
                        <span className={`inline-flex items-center gap-1 text-sm ${record.status === 'approved' ? 'font-medium text-zinc-950 dark:text-zinc-50' : 'text-zinc-600 dark:text-zinc-400'}`}>
                          <span className="sr-only">{t('statusLabel')}: </span>
                          {record.status === 'approved' && <CheckCircle size={14} {...icon} />}
                          {record.status === 'declined' && <XCircle size={14} {...icon} />}
                          {t(`status_${record.status}`)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{t(`type_${record.type}`)}</p>
                      {record.note && <p className="mt-2 max-w-prose text-sm leading-6 [overflow-wrap:anywhere]">{record.note}</p>}
                      {record.status !== 'declined' && (
                        <div className="mt-4">
                          <CancelLeaveButton leaveRequestId={record.id} approved={record.status === 'approved'} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
    </main>
  );
}
