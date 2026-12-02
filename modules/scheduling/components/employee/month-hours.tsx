import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import type { MyMonthHours } from '@/modules/scheduling/server/employee-month';

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * This month on the employee's home: hours the published schedule covers
 * against the month's target, how many are left, and where they fall. The
 * figures are the text; the bar only repeats them, so it is hidden from
 * assistive technology and never carries meaning by colour alone.
 */
export async function MonthHours({ hours }: { hours: MyMonthHours }) {
  // Nothing scheduled and nothing to aim for: the section would only say zero.
  if (hours.done + hours.ahead === 0 && hours.target === null) return null;
  const t = await getTranslations('EmployeeMonth');
  const locale = await getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const h = (value: number) => number.format(value);
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' })
    .format(new Date(`${hours.month}T12:00:00Z`));
  const covered = Math.round((hours.done + hours.ahead) * 10) / 10;
  const left = hours.target === null ? null : Math.max(0, Math.round((hours.target - covered) * 10) / 10);
  const share = hours.target ? Math.min(1, covered / hours.target) : 0;

  return (
    <section aria-labelledby="month-hours" className="mt-10 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 id="month-hours" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{t('title', { month: monthName })}</h2>
      {/* Not monospace: its space is a full cell wide, so "8 h" read as "8  h". */}
      <p className="mt-3 text-3xl font-medium tabular-nums">
        {hours.target === null ? t('covered', { hours: h(covered) }) : t('coveredOf', { hours: h(covered), target: h(hours.target) })}
      </p>
      {hours.target !== null && (
        <>
          <div aria-hidden className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div className="h-full rounded-full bg-accent" style={{ width: `${share * 100}%` }} />
          </div>
          <p className="mt-3 text-base font-medium">{left ? t('left', { hours: h(left) }) : t('reached')}</p>
        </>
      )}
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400 tabular-nums">{t('split', { done: h(hours.done), ahead: h(hours.ahead) })}</p>
      {hours.target === null && (
        <p className="mt-2">
          <Link href="/employee/preferences?section=schedule" className={linkClass}>{t('setTarget')}</Link>
        </p>
      )}

      {hours.locations.length > 1 && (
        <ul aria-label={t('byLocation')} className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
          {hours.locations.map((location) => (
            <li key={location.locationId} className="flex items-baseline justify-between gap-4 py-3">
              <span className="text-base">{location.locationName}</span>
              <span className="text-base font-medium tabular-nums">{t('hours', { hours: h(location.done + location.ahead) })}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
