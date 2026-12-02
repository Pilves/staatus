import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { CaretLeft, CaretRight } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import type { MyMonthReport } from '@/modules/scheduling/server/employee-month';

const arrow = 'inline-flex size-11 touch-manipulation items-center justify-center rounded-md [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const row = 'flex items-baseline justify-between gap-4 py-3';

/**
 * The employee's own report on Me, one month at a time
 * (`?month=YYYY-MM`, this month by default): the hours the published schedule
 * gave them, done and still scheduled, per location; beside them the hours
 * they clocked, the hours on public holidays and their approved time off.
 * Hours only: pay stays with the owner's payroll (payroll.md §3c.2).
 */
export async function MyReports({ report }: { report: MyMonthReport }) {
  const t = await getTranslations('EmployeeReports');
  const leaveText = await getTranslations('EmployeeLeave');
  const locale = await getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const h = (value: number) => number.format(value);
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${report.month}T12:00:00Z`));
  const [year, month] = report.month.split('-').map(Number);
  const href = (by: number) =>
    `/employee/preferences?section=reports&month=${new Date(Date.UTC(year, month - 1 + by, 1)).toISOString().slice(0, 7)}`;
  const total = Math.round((report.done + report.ahead) * 10) / 10;
  const { holidayHours } = report;

  return (
    <section aria-labelledby="report-month">
      <div className="flex items-center justify-between gap-2">
        <h3 id="report-month" className="text-sm font-medium text-zinc-600 first-letter:uppercase dark:text-zinc-400">{monthName}</h3>
        <nav aria-label={t('months')} className="flex">
          <Link href={href(-1)} aria-label={t('previousMonth')} className={arrow}><CaretLeft size={16} {...icon} /></Link>
          {report.current
            ? <span aria-hidden className="size-11" />
            : <Link href={href(1)} aria-label={t('nextMonth')} className={arrow}><CaretRight size={16} {...icon} /></Link>}
        </nav>
      </div>
      <p className="mt-2 text-3xl font-medium tabular-nums">{t('hours', { hours: h(total) })}</p>
      {total === 0
        ? <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{t('none')}</p>
        : <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400 tabular-nums">{t('split', { done: h(report.done), ahead: h(report.ahead) })}</p>}
      {report.locations.length > 1 && (
        <ul aria-label={t('byLocation')} className="mt-3 divide-y divide-zinc-300 dark:divide-zinc-700">
          {report.locations.map((location) => (
            <li key={location.locationId} className={row}>
              <span className="text-base">{location.locationName}</span>
              <span className="text-base font-medium tabular-nums">{t('hours', { hours: h(location.done + location.ahead) })}</span>
            </li>
          ))}
        </ul>
      )}
      {(report.clocked !== null || holidayHours) && (
        <dl className="mt-3 divide-y divide-zinc-300 border-t border-zinc-300 dark:divide-zinc-700 dark:border-zinc-700">
          {report.clocked !== null && <div className={row}>
            <dt className="text-base">{t('clocked')}</dt>
            <dd className="text-base font-medium tabular-nums">{t('hours', { hours: h(report.clocked) })}</dd>
          </div>}
          {holidayHours && <div className={row}>
            <dt className="text-base">{t('onHolidays')}</dt>
            <dd className="text-base font-medium tabular-nums">{holidayHours.clocked === null
              ? t('hours', { hours: h(holidayHours.scheduled) })
              : t('holidaySplit', { scheduled: h(holidayHours.scheduled), clocked: h(holidayHours.clocked) })}</dd>
          </div>}
        </dl>
      )}
      {report.leave.length > 0 && (
        <section aria-labelledby="report-leave" className="mt-6">
          <h4 id="report-leave" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{t('timeOff')}</h4>
          <dl className="mt-1 divide-y divide-zinc-300 dark:divide-zinc-700">
            {report.leave.map((leave) => (
              <div key={leave.type} className={row}>
                <dt className="text-base">{leaveText(`type_${leave.type}`)}</dt>
                <dd className="text-base font-medium tabular-nums">{leave.days === null ? t('notCounted') : t('days', { days: leave.days })}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </section>
  );
}
