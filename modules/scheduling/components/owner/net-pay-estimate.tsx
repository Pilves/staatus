import { getLocale, getTranslations } from 'next-intl/server';
import { erasedPersonLabel } from '@/lib/people/person-name';
import type { PayrollRow } from '@/modules/scheduling/server/payroll/export';
import type { NetPayEstimates } from '@/modules/scheduling/server/payroll/net/operations';

const cell = 'px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap';

/**
 * The net pay ESTIMATE for one exported period (ADR 0034), below the hours and
 * gross it is computed from. Always under the estimate label: the payable
 * amounts come from the accounting software.
 */
export async function NetPayEstimate({ rows, estimates }: { rows: PayrollRow[]; estimates: NetPayEstimates }) {
  if (estimates.status === 'off') return null;
  const t = await getTranslations('NetPay');
  const locale = await getLocale();
  const nameOf = (row: PayrollRow) => (row.erased ? erasedPersonLabel(locale) : row.employeeName);
  const euros = (cents: number | undefined) => cents === undefined ? '—'
    : new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);

  const heading = (
    <>
      <h2 id="payroll-net" className="text-lg font-medium">{t('title')}</h2>
      <p className="mt-2 max-w-prose text-sm leading-6 font-medium">{t('label')}</p>
    </>
  );
  if (estimates.status === 'unavailable') {
    return (
      <section aria-labelledby="payroll-net" className="mt-10">
        {heading}
        <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t(`unavailable.${estimates.reason}`)}</p>
      </section>
    );
  }

  const keys = ['gross', ...estimates.lineCodes.map((code) => `line.${code}`), 'net', 'employerCost'];
  /** One person's figures in column order, or why there are none. */
  const figures = (row: PayrollRow): string[] | string => {
    const found = estimates.rows.find((r) => r.employeeId === row.employeeId);
    if (!found || 'missing' in found) return t(`missing.${found?.missing ?? 'no_profile'}`);
    const { estimate } = found;
    return [
      euros(row.pay?.grossCents),
      ...estimates.lineCodes.map((code) => euros(estimate.lines.find((l) => l.code === code)?.amountCents)),
      euros(estimate.netCents), euros(estimate.employerCostCents),
    ];
  };

  return (
    <section aria-labelledby="payroll-net" className="mt-10">
      {heading}
      <ul className="mt-5 divide-y divide-zinc-300 border-y border-zinc-300 sm:hidden dark:divide-zinc-700 dark:border-zinc-700">
        {rows.map((row) => {
          const values = figures(row);
          return (
            <li key={row.employeeId} className="py-4">
              <p className="font-medium [overflow-wrap:anywhere]">{nameOf(row)}</p>
              {typeof values === 'string' ? <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{values}</p> : (
                <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                  {values.map((value, index) => (
                    <div key={keys[index]} className="contents">
                      <dt className="text-zinc-600 dark:text-zinc-400">{t(`column.${keys[index]}`)}</dt>
                      <dd className="text-right font-mono tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-5 hidden overflow-x-auto sm:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-300 text-left dark:border-zinc-700">
              <th scope="col" className="py-3 pr-3 font-medium">{t('employee')}</th>
              {keys.map((key) => <th key={key} scope="col" className="px-3 py-3 text-right font-medium">{t(`column.${key}`)}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-300 dark:divide-zinc-700">
            {rows.map((row) => {
              const values = figures(row);
              return (
                <tr key={row.employeeId}>
                  <th scope="row" className="py-3 pr-3 text-left font-medium [overflow-wrap:anywhere]">{nameOf(row)}</th>
                  {typeof values === 'string'
                    ? <td colSpan={keys.length} className="px-3 py-3 text-left text-zinc-600 dark:text-zinc-400">{values}</td>
                    : values.map((value, index) => <td key={keys[index]} className={cell}>{value}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-4 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('basisNote')}</p>
    </section>
  );
}
