import type { ReactNode } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { CheckCircle, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { secondaryButtonClass } from '@/components/kit/form-styles';
import { LoadError } from '@/components/kit/load-error';
import { dayFormat, formatDateRange } from '@/lib/i18n/dates';
import { pageRead } from '@/lib/http/page-read';
import { uuidPattern } from '@/lib/people/input';
import { listLocations } from '@/lib/people/locations';
import { erasedPersonLabel } from '@/lib/people/person-name';
import { getCompliance, type ComplianceDetail, type ComplianceFinding } from '@/modules/scheduling/server/compliance';
import { getLabourCost } from '@/modules/scheduling/server/payroll/labour-cost';
import { HoursAllowanceForm } from '@/modules/scheduling/components/owner/hours-allowance-form';
import { getHoursAllowances } from '@/modules/scheduling/server/hours-allowances';
import { getPeriod } from '@/modules/scheduling/server/periods';

const costCell = 'px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap';
const linkClass = 'inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** The tab names the period the way its own page does: location and dates in the reader's locale. */
export async function generateMetadata({ params }: { params: Promise<{ periodId: string }> }) {
  const { periodId } = await params;
  // A malformed id 404s in the page; failing here first keeps this title off that response.
  if (!uuidPattern.test(periodId)) notFound();
  const t = await getTranslations('Compliance');
  const request = await pageRequest();
  const [periodRead, locationRead] = await Promise.allSettled([getPeriod(request, periodId), listLocations(request)]);
  const period = periodRead.status === 'fulfilled' && 'period' in periodRead.value ? periodRead.value.period : null;
  if (!period) return { title: t('heading') };
  const locations = locationRead.status === 'fulfilled' && 'locations' in locationRead.value ? locationRead.value.locations : [];
  return {
    title: t('pageTitle', {
      location: locations.find((l) => l.id === period.locationId)?.name ?? '',
      dates: formatDateRange(await getLocale(), period.startDate, period.endDate),
    }),
  };
}

/**
 * The compliance report for one period (scheduling spec §3.4
 * "Compliance report"): the verdict first, then each person's findings with
 * the section of the Act and the numbers, and the hours behind them. Read-only,
 * one read, no client code.
 */
export default async function OwnerCompliancePage({ params }: { params: Promise<{ periodId: string }> }) {
  const t = await getTranslations('Compliance');
  const cost = await getTranslations('LabourCost');
  const locale = await getLocale();
  const { periodId } = await params;
  const request = await pageRequest();
  const path = `/owner/periods/${encodeURIComponent(periodId)}`;
  // The cost is owner-only (payroll.md §3c.1): a manager's read is refused and the section is simply absent.
  const [settled, costSettled, allowanceSettled] = await Promise.allSettled([getCompliance(request, periodId), getLabourCost(request, periodId), getHoursAllowances(request, periodId)]);

  const subject = settled.status === 'fulfilled' && 'compliance' in settled.value ? settled.value.compliance.period : null;
  const back = <Link href={subject ? `/owner/periods?${new URLSearchParams({ venue: subject.locationId, date: subject.startDate, view: 'month' })}` : '/owner/periods'} className={linkClass}>{(await getTranslations('OwnerNav'))('schedule')}</Link>;
  // A configuration problem, not a missing page: said in words rather than a 404.
  const configError = settled.status === 'fulfilled' && 'error' in settled.value ? settled.value.error : null;
  if (configError === 'accounting_window_too_short' || configError === 'unknown_jurisdiction') {
    return (
      <main>
        {back}
        <h1 className="mt-4 text-3xl font-medium text-balance">{t('heading')}</h1>
        <p className="mt-4 text-base leading-7 text-zinc-700 dark:text-zinc-300">{t(configError === 'unknown_jurisdiction' ? 'unknownJurisdiction' : 'windowTooShort')}</p>
      </main>
    );
  }
  const read = pageRead(settled, { moduleId: 'scheduling' });
  if ('denied' in read) return <AccessDenied />;
  if (!('ok' in read)) {
    return (
      <main>
        {back}
        <h1 className="mt-4 text-3xl font-medium text-balance">{t('heading')}</h1>
        <LoadError message={t('loadError')} reload={t('reload')} path={`${path}/compliance`} />
      </main>
    );
  }

  const { period, timeZone, employees, report } = read.ok.compliance;
  const dates = formatDateRange(locale, period.startDate, period.endDate);
  const name = (id: string) => employees[id] ?? erasedPersonLabel(locale);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const clock = dayFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const day = (value: string) => formatDateRange(locale, value, value);
  const hoursOf = (value: number) => t('hoursValue', { hours: number.format(value) });

  /** One sentence with the numbers, from the finding's own figures. */
  const sentence = (detail: ComplianceDetail): string => {
    switch (detail.kind) {
      case 'daily_rest':
        return t('detail_daily_rest', { rest: number.format(detail.restHours), required: detail.requiredHours, from: clock.format(detail.restFrom), to: clock.format(detail.restTo) });
      case 'weekly_rest':
        return t(detail.summedWorkingTime ? 'detail_weekly_rest_summed' : 'detail_weekly_rest', { rest: number.format(detail.restHours), required: detail.requiredHours, to: clock.format(detail.windowTo) });
      case 'max_hours':
        return detail.monthlyCap === null
          ? t('detail_max_hours', { hours: number.format(detail.hours), cap: number.format(detail.capHours), weekly: detail.weeklyCap, weeks: number.format(report.accountingWindow.weeks), from: day(report.accountingWindow.from), to: day(report.accountingWindow.to) })
          : t('detail_max_hours_month', { hours: number.format(detail.hours), cap: number.format(detail.capHours), monthly: number.format(detail.monthlyCap), weeks: number.format(report.accountingWindow.weeks), from: day(report.accountingWindow.from), to: day(report.accountingWindow.to) });
      case 'overlap':
        return t('detail_overlap', { from: clock.format(detail.otherFrom), to: clock.format(detail.otherTo) });
      case 'minor_night':
        return t('detail_minor_night', { from: clock.format(detail.shiftFrom), to: clock.format(detail.shiftTo), nightFrom: detail.nightFromHour, nightTo: detail.nightToHour });
      case 'minor_daily':
        return t('detail_minor_daily', { hours: number.format(detail.hours), cap: detail.capHours, date: day(detail.date), term: String(detail.schoolTerm) });
      case 'minor_weekly':
        return t('detail_minor_weekly', { hours: number.format(detail.hours), cap: detail.capHours, to: clock.format(detail.windowTo), term: String(detail.schoolTerm) });
      case 'minor_rest':
        return t('detail_minor_rest', { rest: number.format(detail.restHours), required: detail.requiredHours, from: clock.format(detail.restFrom), to: clock.format(detail.restTo) });
      case 'minor_bracket':
        return t('detail_minor_bracket', { from: clock.format(detail.shiftFrom), to: clock.format(detail.shiftTo) });
      case 'night_work':
        return t('detail_night_work', { hours: number.format(detail.hours), cap: detail.capHours, night: number.format(detail.nightHours), to: clock.format(detail.windowTo) });
      case 'breaks':
        return t('detail_breaks', { count: detail.shifts, shortest: detail.shortestMinutes, required: detail.requiredMinutes, after: number.format(detail.afterHours) });
    }
  };

  // Grouped by person, in name order; within a person the report already puts violations first.
  const byEmployee = new Map<string, ComplianceFinding[]>();
  for (const finding of report.findings) byEmployee.set(finding.employeeId, [...(byEmployee.get(finding.employeeId) ?? []), finding]);
  const byName = (a: string, b: string) => name(a).localeCompare(name(b), locale);
  const groups = [...byEmployee.entries()].sort(([a], [b]) => byName(a, b));
  const totals = [...report.totals].sort((a, b) => byName(a.employeeId, b.employeeId));
  const compliant = report.verdict.kind === 'compliant';
  const labour = costSettled.status === 'fulfilled' && 'cost' in costSettled.value && costSettled.value.cost.rows.length > 0
    ? costSettled.value.cost
    : null;
  const euros = (cents: number | undefined) => cents === undefined ? '—'
    : new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);
  const minutes = (value: number | null) => value === null ? '—'
    : new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 60);
  type CostRow = NonNullable<typeof labour>['rows'][number];
  // An erased person's worked hours stay, without the `[deleted] [deleted]` placeholder (§2.5).
  const personName = (row: CostRow) => (row.erased ? cost('erasedName') : row.employeeName);
  const costFigures = (row: CostRow): [string, ReactNode][] => [
    ['hours', minutes(row.totalMinutes)],
    ['night', minutes(row.nightMinutes)],
    ['holiday', minutes(row.holidayMinutes)],
    ['overtime', minutes(row.overtimeMinutes)],
    ['rate', row.salary ? cost('perMonth', { amount: euros(Math.round(Number(row.salary) * 100)) }) : row.rate === null ? <span className="font-sans text-zinc-600 dark:text-zinc-400">{cost(row.rateVaries ? 'rateVaries' : 'noRate')}</span> : euros(Math.round(Number(row.rate) * 100))],
    ['gross', euros(row.pay?.grossCents)],
  ];

  return (
    <main>
      {back}
      <h1 className="mt-4 text-2xl font-medium text-balance sm:text-3xl">{t('heading')}</h1>
      <p className="mt-2 text-base text-zinc-700 [overflow-wrap:anywhere] dark:text-zinc-300">
        {t('subject', { location: period.locationName, dates })}
        <span aria-hidden> · </span>
        {t('act')}
      </p>

      {/* The verdict: icon and words, never colour alone (§4.3). */}
      <p className={`mt-6 flex items-start gap-2 text-lg font-medium ${compliant ? '' : 'text-amber-900 dark:text-amber-200'}`}>
        {compliant
          ? <CheckCircle size={24} {...icon} className="mt-0.5 shrink-0" />
          : <WarningCircle size={24} {...icon} className="mt-0.5 shrink-0" />}
        <span>{compliant ? t('verdict_compliant') : t('verdict_issues', { count: report.verdict.kind === 'issues' ? report.verdict.count : 0 })}</span>
      </p>
      {period.status === 'draft' && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('draftNote')}</p>}
      {totals.length === 0 && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('empty')}</p>}

      {allowanceSettled.status === 'fulfilled' && 'view' in allowanceSettled.value
        ? <HoursAllowanceForm periodId={periodId} view={allowanceSettled.value.view} />
        : <LoadError message={t('allowancesLoadError')} reload={t('reload')} path={`${path}/compliance`} />}

      {groups.length > 0 && (
        <section aria-labelledby="compliance-findings" className="mt-10">
          <h2 id="compliance-findings" className="text-lg font-medium">{t('findingsTitle')}</h2>
          {groups.map(([employeeId, findings]) => (
            <div key={employeeId} className="mt-5">
              <h3 className="text-base font-medium [overflow-wrap:anywhere]">{name(employeeId)}</h3>
              <ul className="mt-2 divide-y divide-zinc-300 dark:divide-zinc-700">
                {findings.map((f) => (
                  <li key={`${f.rule}-${f.from}-${f.shiftIds.join('.')}`} className="py-3 text-sm leading-6">
                    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className={`font-medium ${f.severity === 'violation' ? 'text-amber-900 dark:text-amber-200' : ''}`}>{t(`severity_${f.severity}`)}</span>
                      <span aria-hidden>·</span>
                      <span>{t(`rule_${f.rule}`)}</span>
                      <span className="text-zinc-600 dark:text-zinc-400">{f.section}</span>
                      <span aria-hidden>·</span>
                      <span className="tabular-nums text-zinc-600 dark:text-zinc-400">{formatDateRange(locale, f.from, f.to)}</span>
                      {f.isManualOverride && (
                        <span className="text-xs font-medium">{t('override')}</span>
                      )}
                    </p>
                    <p className="mt-0.5 text-zinc-700 dark:text-zinc-300">{sentence(f.detail)}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {totals.length > 0 && (
        <section aria-labelledby="compliance-totals" className="mt-10">
          <h2 id="compliance-totals" className="text-lg font-medium">{t('totalsTitle')}</h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{t('accountingWindow', { dates: formatDateRange(locale, report.accountingWindow.from, report.accountingWindow.to) })}</p>
          <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
            {totals.map((row) => (
              <li key={row.employeeId} className="py-4">
                <p className="flex flex-wrap items-baseline gap-x-2 text-base font-medium break-words">
                  {name(row.employeeId)}
                  {row.isMinor && <span className="text-xs font-normal text-zinc-600 dark:text-zinc-400">{t('minorTag')}</span>}
                  {row.summedWorkingTime && <span className="text-xs font-normal text-zinc-600 dark:text-zinc-400">{t('summedTag')}</span>}
                </p>
                <dl className="mt-1 grid grid-cols-3 gap-x-4 text-sm">
                  <dt className="text-xs text-zinc-600 dark:text-zinc-400">{t('col_period')}</dt>
                  <dt className="text-xs text-zinc-600 dark:text-zinc-400">{t('col_accounting')}</dt>
                  <dt className="text-xs text-zinc-600 dark:text-zinc-400">{t('col_cap')}</dt>
                  <dd className="tabular-nums">{hoursOf(row.periodHours)}</dd>
                  <dd className="tabular-nums">{hoursOf(row.accountingHours)}</dd>
                  <dd className="tabular-nums">{row.capHours === null ? t('noCap') : hoursOf(row.capHours)}</dd>
                </dl>
              </li>
            ))}
          </ul>
          {/* A plain download navigation, not a fetch: the route's `Content-Disposition` names the file. */}
          <p className="mt-6">
            <a href={`/api/owner/periods/${encodeURIComponent(periodId)}/compliance.csv`} download className={secondaryButtonClass}>
              {t('downloadCsv')}
            </a>
          </p>
        </section>
      )}

      {labour && (
        <section aria-labelledby="labour-cost-title" id="labour-cost" className="mt-10">
          <h2 id="labour-cost-title" className="text-lg font-medium">{cost('title')}</h2>
          <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{cost('description')}</p>
          {/* A phone gets one card per person, every figure labelled; the table needs the width of a tablet. */}
          <ul className="mt-4 divide-y divide-zinc-300 border-y border-zinc-300 sm:hidden dark:divide-zinc-700 dark:border-zinc-700">
            {labour.rows.map((row) => (
              <li key={row.employeeId} className="py-3">
                <p className="text-base font-medium break-words">{personName(row)}</p>
                <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  {costFigures(row).map(([key, value]) => (
                    <div key={key} className="flex items-baseline justify-between gap-2">
                      <dt className="text-zinc-600 dark:text-zinc-400">{cost(`col_${key}`)}</dt>
                      <dd className="tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
            <li className="flex items-baseline justify-between gap-4 py-3 font-medium">
              <span>{cost('total')}</span>
              <span className="tabular-nums">{cost('hoursValue', { hours: minutes(labour.totalMinutes) })} · {euros(labour.grossCents)}</span>
            </li>
          </ul>
          <div role="region" aria-labelledby="labour-cost-title" tabIndex={0} className="mt-4 hidden overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-300 text-left dark:border-zinc-700">
                  <th scope="col" className="py-3 pr-3 font-medium">{cost('employee')}</th>
                  {(['hours', 'night', 'holiday', 'overtime', 'rate', 'gross'] as const).map((key) => (
                    <th key={key} scope="col" className="px-3 py-3 text-right font-medium whitespace-nowrap">{cost(`col_${key}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-300 dark:divide-zinc-700">
                {labour.rows.map((row) => (
                  <tr key={row.employeeId}>
                    <th scope="row" className="py-3 pr-3 text-left font-medium break-words">{personName(row)}</th>
                    {costFigures(row).map(([key, value]) => <td key={key} className={costCell}>{value}</td>)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-zinc-300 font-medium dark:border-zinc-700">
                  <th scope="row" className="py-3 pr-3 text-left">{cost('total')}</th>
                  <td className={costCell}>{minutes(labour.totalMinutes)}</td>
                  <td colSpan={5} className={costCell}>{euros(labour.grossCents)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {labour.rows.some((row) => row.erased) && <p className="mt-3 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{cost('erasedNote')}</p>}
          {labour.unpriced > 0 && (
            <p className="mt-3 text-sm leading-6 text-amber-900 dark:text-amber-200">
              {cost('unpriced', { count: labour.unpriced })}
              {' '}
              <Link href="/owner/payroll?tab=rates" className="inline-flex min-h-11 items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-8">{cost('setRates')}</Link>
            </p>
          )}
          <p className="mt-3 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{cost('overtimeNote')}</p>
        </section>
      )}
    </main>
  );
}
