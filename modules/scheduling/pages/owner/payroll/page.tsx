import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { labelClass, secondaryButtonClass, selectClass } from '@/components/kit/form-styles';
import { LoadError } from '@/components/kit/load-error';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pageRead } from '@/lib/http/page-read';
import { logAdminFailure } from '@/lib/logging';
import { erasedPersonLabel } from '@/lib/people/person-name';
import { NetPayEstimate } from '@/modules/scheduling/components/owner/net-pay-estimate';
import { EtTaxProfileForm, NetPaySwitch, type EtProfileValue } from '@/modules/scheduling/components/owner/net-pay-forms';
import { PayPolicyForm } from '@/modules/scheduling/components/owner/pay-policy-form';
import { PayrollPeriodClose } from '@/modules/scheduling/components/owner/payroll-period-close';
import { PayTermsForm } from '@/modules/scheduling/components/owner/pay-terms-form';
import { getPayrollExport, listPayrollPeriods, type PayrollRow } from '@/modules/scheduling/server/payroll/export';
import { getNetPayEstimates, listTaxProfiles } from '@/modules/scheduling/server/payroll/net/operations';
import { getPayPolicy } from '@/modules/scheduling/server/payroll/pay-policy';
import { listPayTerms } from '@/modules/scheduling/server/payroll/pay-terms';
import { formatDay } from '@/lib/i18n/dates';
import { PeopleTabs } from '@/components/people/people-tabs';

export async function generateMetadata() {
  const t = await getTranslations('OwnerPayroll');
  return { title: t('pageTitle') };
}

const secondary = 'text-base leading-7 text-zinc-600 dark:text-zinc-400';
const cell = 'px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap';
/** The summary line of the admin account requests. */
const summaryClass = 'min-h-11 cursor-pointer rounded-sm py-2 text-sm outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent';
const summaryAction = 'font-medium underline underline-offset-4';
const leaveTypes = ['holiday', 'sick', 'unpaid', 'other'] as const;

/**
 * Hours and supplements per employee for one location's accounting period
 * (payroll.md §3c.4), part of scheduling (ADR 0028). Owner only; the managers'
 * layout above lets managers in, so this page closes the door itself.
 */
export default async function OwnerPayrollPage({ searchParams }: { searchParams: Promise<{ periodId?: string; tab?: string }> }) {
  if (!await requirePageAccess(['owner'])) return <AccessDenied ownerOnly />;
  const t = await getTranslations('OwnerPayroll');
  const n = await getTranslations('NetPay');
  const locale = await getLocale();
  const request = await pageRequest();
  // The export names an erased person in English for the file; the page says it in the reader's language (§2.5).
  const nameOf = (row: PayrollRow) => (row.erased ? erasedPersonLabel(locale) : row.employeeName);

  const [periodsSettled, termsSettled, policySettled, taxSettled] = await Promise.allSettled([
    listPayrollPeriods(request), listPayTerms(request), getPayPolicy(request), listTaxProfiles(request),
  ]);
  // Without scheduling access this redirects like every scheduling owner page.
  const periodsRead = pageRead(periodsSettled, { moduleId: 'scheduling' });
  if ('denied' in periodsRead) return <AccessDenied />;
  const periods = 'ok' in periodsRead ? periodsRead.ok.periods : null;
  const query = await searchParams;
  const requested = query.periodId;
  // Period first, the way the page is used each month; rates and settings change rarely (owner, 2026-10-27).
  const tab = query.tab === 'rates' || query.tab === 'settings' ? query.tab : 'period';
  const selected = periods?.find((p) => p.id === requested) ?? periods?.[0];
  const periodId = selected?.id;
  // Not `pageRead`: `holidays_unknown` is an answer to show, not a 404. Only the Period tab shows the figures.
  const exported = periodId && tab === 'period' ? await getPayrollExport(request, { periodId }).catch(() => {
    logAdminFailure('ownerPayrollExport');
    return null;
  }) : null;
  const holidaysUnknown = exported !== null && 'error' in exported && exported.error === 'holidays_unknown';
  const data = exported && !('error' in exported) ? exported : null;
  const termsRead = pageRead(termsSettled, { moduleId: 'scheduling' });
  const terms = 'ok' in termsRead ? termsRead.ok : null;
  // Not `pageRead`: `unsupported_jurisdiction` is an answer to show.
  const policyView = policySettled.status === 'fulfilled' ? policySettled.value : null;
  const policyUnsupported = policyView !== null && 'error' in policyView && policyView.error === 'unsupported_jurisdiction';
  const pay = policyView && !('error' in policyView) ? policyView : null;
  const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  // One formatter each, not one per cell: building them is the costly part.
  const percentFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percent = (value: string) => percentFormat.format(Number(value));
  const taxRead = pageRead(taxSettled, { moduleId: 'scheduling' });
  const tax = 'ok' in taxRead ? taxRead.ok : null;
  // The estimate is an addition: when it fails, the hours and gross still show.
  const estimates = data && tax?.enabled ? await getNetPayEstimates(request, data).catch(() => {
    logAdminFailure('ownerPayrollExport');
    return null;
  }) : null;

  const date = (value: string) => formatDay(locale, value);
  const hoursFormat = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const euroFormat = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  const hours = (minutes: number | null) => minutes === null ? '—' : hoursFormat.format(minutes / 60);
  const euros = (cents: number | undefined) => cents === undefined ? '—' : euroFormat.format(cents / 100);
  /** One person's figures in column order, for the table and the phone list alike. */
  const figures = (row: PayrollRow) => [
    ['total', hours(row.totalMinutes)], ['night', hours(row.nightMinutes)], ['holiday', hours(row.holidayMinutes)],
    ['overtime', hours(row.overtimeMinutes)], ['agreed', hours(row.agreedMinutes)],
    ['rate', row.rateVaries ? t('rateVaries') : row.salary ? t('perMonth', { amount: euros(Math.round(Number(row.salary) * 100)) })
      : row.rate === null ? '—' : euros(Math.round(Number(row.rate) * 100))], ['gross', euros(row.pay?.grossCents)],
  ] as const;
  const onLeave = data?.rows.filter((row) => leaveTypes.some((type) => row.leave[type] > 0)) ?? [];

  return (
    <main data-wide>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <p className={`mt-3 max-w-prose ${secondary}`}>{t('description')}</p>
      {(() => {
        const tabs = [
          { href: periodId ? `?${new URLSearchParams({ periodId })}` : '?tab=period', label: t('tabPeriod'), key: 'period' },
          { href: '?tab=rates', label: t('termsTitle'), key: 'rates' },
          { href: '?tab=settings', label: t('tabSettings'), key: 'settings' },
        ];
        return <PeopleTabs label={t('tabsLabel')} items={tabs} current={tabs.find((item) => item.key === tab)?.href} />;
      })()}

      {tab === 'period' && <>
      <section aria-labelledby="payroll-period" className={`mt-8 ${periods?.length ? 'border-b border-zinc-300 pb-8 dark:border-zinc-700' : ''}`}>
        <h2 id="payroll-period" className="mb-6 text-lg font-medium">{t('periodTitle')}</h2>
        {!periods ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/payroll" />
          : periods.length === 0 ? <p className={secondary}>{t('noPeriods')}</p>
            : (
              <form method="get" className="flex flex-wrap items-end gap-4">
                {/* Full width on a phone, so the whole "location · from – to" option shows; the button wraps below. */}
                <div className="w-full space-y-2 sm:w-auto sm:min-w-64 sm:flex-1">
                  <label className={labelClass} htmlFor="periodId">{t('period')}</label>
                  <select id="periodId" name="periodId" defaultValue={periodId} className={selectClass}>
                    {periods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {t('periodOption', { location: p.locationName, from: date(p.from), to: date(p.to), state: t(`stateShort.${p.state}`) })}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className={secondaryButtonClass}>{t('show')}</button>
              </form>
            )}
        {selected && (
          // Open, exported or closed (ADR 0041); only an ended period can be closed.
          <div className="mt-6 space-y-3">
            <p className="max-w-prose text-sm leading-6">
              <span className="font-medium">{t(`state.${selected.state}`, { date: date(selected.closedOn ?? selected.exportedOn ?? selected.to) })}</span>{' '}
              {t(`stateNext.${selected.state === 'closed' ? 'closed' : selected.ended ? 'canClose' : 'notEnded'}`)}
            </p>
            {(selected.ended || selected.state === 'closed') && (
              <PayrollPeriodClose key={`${selected.id}-${selected.state}`} periodId={selected.id} closed={selected.state === 'closed'} />
            )}
          </div>
        )}
      </section>

      {periodId && (
        <section aria-labelledby="payroll-rows" className="mt-10">
          <h2 id="payroll-rows" className="text-lg font-medium">{t('rowsTitle')}</h2>
          {holidaysUnknown ? <p className={`mt-4 ${secondary}`}>{t('holidaysUnknown')}</p>
            : !data ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/payroll" />
              : (
                <>
                  <p className="mt-2 text-sm leading-6 font-medium">{t(data.source === 'attendance' ? 'sourceAttendance' : 'sourceSchedule')}</p>
                  {data.rows.length === 0 ? <p className={`mt-4 ${secondary}`}>{t('empty')}</p> : (<>
                    {/* A phone gets one block per person instead of eight columns scrolled sideways. */}
                    <ul className="mt-5 divide-y divide-zinc-300 border-y border-zinc-300 sm:hidden dark:divide-zinc-700 dark:border-zinc-700">
                      {data.rows.map((row) => (
                        <li key={row.employeeId} className="py-4">
                          <p className="font-medium [overflow-wrap:anywhere]">{nameOf(row)}</p>
                          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                            {figures(row).map(([key, value]) => (
                              <div key={key} className="contents">
                                <dt className="text-zinc-600 dark:text-zinc-400">{t(`column.${key}`)}</dt>
                                <dd className="text-right font-mono tabular-nums">{value}</dd>
                              </div>
                            ))}
                          </dl>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-5 hidden overflow-x-auto sm:block">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-zinc-300 text-left dark:border-zinc-700">
                            <th scope="col" className="py-3 pr-3 font-medium">{t('employee')}</th>
                            {(['total', 'night', 'holiday', 'overtime', 'agreed', 'rate', 'gross'] as const).map((key) => (
                              <th key={key} scope="col" className="px-3 py-3 text-right font-medium whitespace-nowrap">{t(`column.${key}`)}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-300 dark:divide-zinc-700">
                          {data.rows.map((row) => (
                            <tr key={row.employeeId}>
                              <th scope="row" className="py-3 pr-3 text-left font-medium [overflow-wrap:anywhere]">{nameOf(row)}</th>
                              {figures(row).map(([key, value]) => <td key={key} className={cell}>{value}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>)}
                  {pay && (
                    <p className="mt-4 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('rulesNote', {
                      from: clock(pay.policy.nightStartMinute), to: clock(pay.policy.nightEndMinute),
                      night: percent(pay.policy.nightPercent), holiday: percent(pay.policy.holidayPercent), overtime: percent(pay.policy.overtimePercent),
                    })}</p>
                  )}
                  {/* Days, not hours or euros: a table of its own, so the hours table keeps its width. */}
                  {data.rows.length > 0 && (<>
                    <h3 id="payroll-leave" className="mt-8 font-medium">{t('leaveTitle')}</h3>
                    <p className="mt-1 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('leaveNote')}</p>
                    {onLeave.length === 0 ? <p className={`mt-3 ${secondary}`}>{t('noLeave')}</p> : (
                      <div className="mt-3 overflow-x-auto">
                        <table aria-labelledby="payroll-leave" className="w-full text-sm">
                          <thead>
                            <tr className="border-b border-zinc-300 text-left dark:border-zinc-700">
                              <th scope="col" className="py-3 pr-3 font-medium">{t('employee')}</th>
                              {leaveTypes.map((type) => (
                                <th key={type} scope="col" className="px-3 py-3 text-right font-medium">{t(`leaveColumn.${type}`)}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-300 dark:divide-zinc-700">
                            {onLeave.map((row) => (
                              <tr key={row.employeeId}>
                                <th scope="row" className="py-3 pr-3 text-left font-medium [overflow-wrap:anywhere]">{nameOf(row)}</th>
                                {leaveTypes.map((type) => <td key={type} className={cell}>{row.leave[type]}</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>)}
                  {/* A leave-only row has no gross to estimate from; its "no rate" reason would mislead. */}
                  {estimates && !('error' in estimates) && <NetPayEstimate rows={data.rows.filter((row) => row.totalMinutes > 0)} estimates={estimates} />}
                  {/* A plain download navigation: the route's `Content-Disposition` names the file. */}
                  <p className="mt-6">
                    <a href={`/api/owner/payroll/export.csv?${new URLSearchParams({ periodId })}`} download className={secondaryButtonClass + ' inline-flex items-center'}>
                      {t('downloadCsv')}
                    </a>
                  </p>
                </>
              )}
        </section>
      )}
      </>}

      {tab === 'rates' && <section aria-labelledby="payroll-terms" className="mt-8">
        <h2 id="payroll-terms" className="sr-only">{t('termsTitle')}</h2>
        <details>
          <summary className={summaryClass}><span className={summaryAction}>{t('termsHow')}</span></summary>
          <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('termsDescription')}</p>
        </details>
        {!terms ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/payroll?tab=rates" />
          : terms.employees.length === 0 ? <p className={`mt-4 ${secondary}`}>{t('noEmployees')}</p>
            : <PayTermsForm people={terms.employees} today={terms.today} hoursBasis={terms.hoursBasis} />}
      </section>}

      {tab === 'settings' && <>
      {/* Closed by default (owner, 2026-09-30): most businesses run on the statutory defaults, so one line says what is in force. */}
      <section aria-labelledby="payroll-policy" className="mt-8">
        <h2 id="payroll-policy" className="text-lg font-medium">{t('policyTitle')}</h2>
        {policyUnsupported ? <p className={`mt-4 ${secondary}`}>{t('policyUnsupported')}</p>
          : !pay ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/payroll?tab=settings" />
            : (
              <details className="mt-2">
                <summary className={summaryClass}>
                  {t(`policySummary.${pay.isDefault ? (pay.jurisdiction === 'NL' ? 'defaultNL' : 'defaultET') : 'saved'}`, {
                    night: percent(pay.policy.nightPercent), holiday: percent(pay.policy.holidayPercent), overtime: percent(pay.policy.overtimePercent),
                  })} <span className={summaryAction}>{t('change')}</span>
                </summary>
                <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(`policyNote.${pay.jurisdiction === 'NL' ? 'NL' : 'ET'}`)}</p>
                {pay.isDefault && <p className="mt-2 text-sm leading-6 font-medium">{t('policyDefault')}</p>}
                <PayPolicyForm key={JSON.stringify(pay.policy)} policy={pay.policy} holidays={pay.holidays} />
              </details>
            )}
      </section>

      <section aria-labelledby="payroll-net-settings" className="mt-12 border-t border-zinc-300 pt-8 dark:border-zinc-700">
        <h2 id="payroll-net-settings" className="text-lg font-medium">{n('settingsTitle')}</h2>
        {!tax ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/payroll?tab=settings" />
          : !tax.supported ? <p className={`mt-4 ${secondary}`}>{n('unsupported')}</p>
            : (
              <details className="mt-2">
                <summary className={summaryClass}>
                  {n(tax.enabled ? 'summaryOn' : 'summaryOff')} <span className={summaryAction}>{tax.enabled ? t('change') : n('turnOn')}</span>
                </summary>
                <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{n('settingsDescription')}</p>
                <p className="mt-2 max-w-prose text-sm leading-6 font-medium">{n('label')}</p>
                <NetPaySwitch enabled={tax.enabled} />
                {tax.enabled && tax.jurisdiction === 'ET' && (
                  <>
                    <p className="mt-4 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{n('profilesDescription')}</p>
                    <div className="mt-2 divide-y divide-zinc-300 dark:divide-zinc-700">
                      {tax.employees.map((person) => (
                        <EtTaxProfileForm key={person.employeeId} employeeId={person.employeeId} name={person.name}
                          profile={person.profile as EtProfileValue | null} />
                      ))}
                    </div>
                  </>
                )}
              </details>
            )}
      </section>
      </>}
    </main>
  );
}
