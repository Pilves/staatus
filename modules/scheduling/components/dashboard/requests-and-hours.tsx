import type { ReactNode } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { CaretRight, ClockClockwise, Tray, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { LeaveRows, readPendingRequests, SwapRows } from './pending-requests';
import { ClockedIn } from '@/modules/attendance/components/clocked-in';
import { RequestsPanel } from './requests-panel';
import { getManagerDashboard, type EmployeeHours, type ManagerDashboard as Dashboard } from '@/modules/scheduling/server/dashboard';
import { formatDateRange } from '@/lib/i18n/dates';
import { LoadError } from '@/components/kit/load-error';
import { pageRead } from '@/lib/http/page-read';

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const mutedClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';
const summaryClass = 'inline-flex min-h-11 cursor-pointer touch-manipulation items-center rounded-md text-lg font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8">
      <h2 id={id} className="text-lg font-medium">{title}</h2>
      {children}
    </section>
  );
}

async function HoursRows({ rows }: { rows: EmployeeHours[] }) {
  const t = await getTranslations('ManagerDashboard');
  return (
    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
      {rows.map((row) => (
        <li key={row.employeeId} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
          <span className="text-base leading-7 [overflow-wrap:anywhere]">{row.name}</span>
          <span className="flex items-center gap-2 text-sm">
            {row.status !== 'ok' && (
              <span className="inline-flex items-center gap-1 font-medium text-amber-900 dark:text-amber-200">
                <WarningCircle size={14} {...icon} className="shrink-0" />
                {t(`hoursStatus_${row.status}`)}
              </span>
            )}
            <span className="font-mono tabular-nums">
              {row.minHours === null && row.maxHours === null
                ? t('hoursOnly', { hours: row.scheduledHours })
                : t('hoursOf', { hours: row.scheduledHours, min: row.minHours ?? '—', max: row.maxHours ?? '—' })}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Shared by Overview and Schedule; approvals keep their existing scope. */
export async function RequestsAndHours({ dashboard, home = false, split = false }: { dashboard: Dashboard; home?: boolean; split?: boolean }) {
  const t = await getTranslations('ManagerDashboard');
  const day = await getTranslations('ManagerDay');
  const leave = await getTranslations('OwnerLeave');
  const locale = await getLocale();
  const { hours, locations } = dashboard;
  const showLocation = locations.length > 1;
  const [pending, now] = await Promise.all([
    readPendingRequests(),
    ClockedIn({ showLocation, wrap: children => <Block id="dashboard-now" title={t('now')}>{children}</Block> }),
  ]);
  const actionable = { ...pending, leave: pending.leave?.filter(row => row.canDecide) ?? null,
    swaps: pending.swaps?.filter(row => row.canDecide) ?? null };
  const needs = (actionable.leave?.length ?? 0) + (actionable.swaps?.length ?? 0);
  const failed = !actionable.leave || !actionable.swaps;
  const flagged = hours.employees.filter((row) => row.status !== 'ok');
  const period = hours.startDate && hours.endDate && formatDateRange(locale, hours.startDate, hours.endDate);
  const label = split ? day('requestsHours', { count: needs }) : day('management', { count: needs });
  const title = split ? day('requestsHours', { count: 0 }) : day('management', { count: 0 });

  return (
    <>
    <RequestsPanel label={label} title={title} closeLabel={day('close')} decisionLabel={leave('decided')} pendingCount={needs} floatingCount={!split} className={`${linkClass} cursor-pointer`} trigger={split ? <><Tray size={18} {...icon} />{title}</> : undefined}>
      {!split && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{day('managementScope')}</p>}
      {(needs > 0 || failed) && (
          <Block id="dashboard-needs" title={t('needsYou', { count: needs })}>
            <div>
              <LeaveRows pending={actionable} home={home} />
              <SwapRows pending={actionable} showLocation={showLocation} />
            </div>
          </Block>
        )}

      {needs === 0 && !failed && <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{t('nothingNeedsYou')}</p>}
      {!split && now}

      {period && (
        <details className="group mt-8">
          <summary className={summaryClass}>
            <CaretRight size={18} {...icon} className="mr-1 shrink-0 transition-transform group-open:rotate-90" />
            {t('hoursTitle', { period, count: flagged.length })}
          </summary>
          {flagged.length > 0 ? <HoursRows rows={flagged} /> : <p className={mutedClass}>{t('hoursAllWithin')}</p>}
          {flagged.length < hours.employees.length && (
            <details className="mt-2">
              <summary className={linkClass}>{t('hoursShowAll', { count: hours.employees.length })}</summary>
              <HoursRows rows={hours.employees} />
            </details>
          )}
          <ul className={`mt-2 ${mutedClass}`}>
            {hours.locations.map((row) => (
              <li key={row.locationId}>{t('hoursAtLocation', { location: row.locationName, hours: row.scheduledHours })}</li>
            ))}
          </ul>
        </details>
      )}
    </RequestsPanel>
    {split && now && <RequestsPanel label={day('workingNow')} title={day('workingNow')} closeLabel={day('close')} decisionLabel={leave('decided')} closeParentDetails className={`${linkClass} cursor-pointer`} trigger={<><ClockClockwise size={18} {...icon} />{day('workingNow')}</>}>
      {now}
    </RequestsPanel>}
    </>
  );
}

export async function ScheduleRequestsAndHours() {
  const request = await pageRequest();
  const settled = await Promise.allSettled([getManagerDashboard(request)]);
  const read = pageRead(settled[0], { moduleId: 'scheduling' });
  if ('denied' in read) return null;
  if ('ok' in read) return <RequestsAndHours dashboard={read.ok.dashboard} split />;
  const t = await getTranslations('ManagerDashboard');
  return <LoadError message={t('loadError')} reload={t('reload')} path="/owner/periods" />;
}
