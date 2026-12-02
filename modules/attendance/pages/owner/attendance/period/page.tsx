import { pageRequest } from '@/lib/auth/page-request';
import { accountingDates } from '@/lib/people/accounting-period';
import Link from 'next/link';
import { ArrowLeft, Funnel } from '@phosphor-icons/react/dist/ssr';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { fieldClass, labelClass, secondaryButtonClass, selectClass } from '@/components/kit/form-styles';
import { LoadError } from '@/components/kit/load-error';
import { getRequestTimeZone } from '@/lib/tenant/context';
import { getPeriodAttendance, MAX_PERIOD_DAYS } from '@/modules/attendance/server/report';
import { isoDateValue } from '@/lib/people/input';
import { listLocations } from '@/lib/people/locations';
import { pageRead } from '@/lib/http/page-read';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { formatDay } from '@/lib/i18n/dates';
import { addDays } from '@/lib/dates';

export async function generateMetadata() {
  const t = await getTranslations('OwnerAttendance');
  return { title: t('periodPageTitle') };
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` moved by whole calendar days; undefined for a date that is not one, so the bound is simply left off. */
function shift(date: string, days: number): string | undefined {
  return Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ? undefined : addDays(date, days);
}

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Totals per employee over a range (T&A design §3 "Manager", period view).
 *
 * The default range is the accounting period of the selected location — the
 * window the hours rules are judged over — which is only defined once one
 * location is chosen; with the filter on every location it is one calendar month
 * ending today, capped like the operation at `MAX_PERIOD_DAYS`.
 */
export default async function OwnerAttendancePeriodPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const t = await getTranslations('OwnerAttendance');
  const locale = await getLocale();
  const request = await pageRequest();
  const params = await searchParams;
  const locationId = one(params.locationId);

  // Only the default range needs the tenant's zone; a range already in the URL
  // is a pair of calendar dates the operation reads in that zone itself.
  const requested = { from: one(params.from)?.match(isoDate)?.[0], to: one(params.to)?.match(isoDate)?.[0] };
  // From the request's cached tenant row, as on the day view.
  const zone = requested.from && requested.to ? null : await getRequestTimeZone();
  const today = localParts(new Date(), zone ?? 'UTC').date;
  const [locationsSettled] = await Promise.allSettled([listLocations(request)]);
  const locationsRead = pageRead(locationsSettled);
  if ('denied' in locationsRead) return <AccessDenied />;
  const locations = 'ok' in locationsRead ? locationsRead.ok.locations : null;

  const weeks = locations?.find((place) => place.id === locationId)?.accountingPeriodWeeks ?? null;
  const to = requested.to ?? today;
  const from = requested.from ?? accountingDates(to, weeks === null ? null : Math.min(weeks, MAX_PERIOD_DAYS / 7)).from;

  // One object for the report and for the download link, so the file cannot
  // quietly stop being what is on screen when a third filter is added.
  const query = { from, to, ...(locationId ? { locationId } : {}) };
  const [periodSettled] = await Promise.allSettled([getPeriodAttendance(request, query)]);
  // A range the report refuses is the owner's typo, not a missing page: say
  // so next to the fields and keep the page around it.
  const refused = periodSettled.status === 'fulfilled' && 'error' in periodSettled.value
    && periodSettled.value.error === 'invalid_request';
  const rangeError = !refused ? null
    : t(!isoDateValue.safeParse(from).success || !isoDateValue.safeParse(to).success ? 'rangeInvalid'
      : from > to ? 'rangeReversed' : 'rangeTooLong', { days: MAX_PERIOD_DAYS });
  const periodRead = refused ? null : pageRead(periodSettled, { moduleId: 'attendance' });
  if (periodRead && 'denied' in periodRead) return <AccessDenied />;
  const period = periodRead && 'ok' in periodRead ? periodRead.ok : null;

  const calendar = (value: string) => formatDay(locale, value, { day: 'numeric', month: 'short' });
  /** "4 h 30 min", never raw minutes — the day view's format. */
  const duration = (minutes: number, signed = false) => {
    const h = Math.floor(Math.abs(minutes) / 60);
    const m = Math.abs(minutes) % 60;
    const parts = [...(h ? [t('hours', { h })] : []), ...(m || !h ? [t('minutes', { m })] : [])];
    return `${minutes < 0 ? '−' : signed && minutes > 0 ? '+' : ''}${parts.join(' ')}`;
  };
  const figures = (row: { scheduledMinutes: number; actualMinutes: number; varianceMinutes: number }) => (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {([['scheduled', row.scheduledMinutes], ['actual', row.actualMinutes], ['variance', row.varianceMinutes]] as const).map(([key, minutes]) => (
        <div key={key} className="flex gap-1.5 whitespace-nowrap">
          <dt className="text-zinc-600 dark:text-zinc-400">{t(`figure_${key}`)}</dt>
          <dd className="tabular-nums">{duration(minutes, key === 'variance')}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <main>
      <Link href={`/owner/attendance${locationId ? `?locationId=${locationId}` : ''}`}
        aria-label={t('dayLink')} title={t('dayLink')}
        className="mb-2 inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
        <ArrowLeft size={20} {...icon} />
      </Link>
      <h1 className="text-3xl font-medium text-balance">{t('periodTitle')}</h1>

      <section aria-labelledby="period-filter" className="mt-10">
        <h2 id="period-filter" className="mb-6 text-lg font-medium">{t('filterTitle')}</h2>
        <form method="get" className="flex flex-wrap items-end gap-4">
          <div className="min-w-40 flex-1 space-y-2">
            <label className={labelClass} htmlFor="from">{t('from')}</label>
            <input id="from" name="from" type="date" defaultValue={from} max={to} min={shift(to, 1 - MAX_PERIOD_DAYS)}
              aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} className={fieldClass} />
          </div>
          <div className="min-w-40 flex-1 space-y-2">
            <label className={labelClass} htmlFor="to">{t('to')}</label>
            <input id="to" name="to" type="date" defaultValue={to} min={from} max={shift(from, MAX_PERIOD_DAYS - 1)}
              aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} className={fieldClass} />
          </div>
          <div className="min-w-48 flex-1 space-y-2">
            <label className={labelClass} htmlFor="locationId">{t('location')}</label>
            <select id="locationId" name="locationId" defaultValue={locationId ?? ''} className={selectClass}>
              <option value="">{t('allLocations')}</option>
              {(locations ?? []).map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
            </select>
          </div>
          <button type="submit" className={`${secondaryButtonClass} inline-flex items-center gap-2`}><Funnel size={18} {...icon} />{t('apply')}</button>
        </form>
        {rangeError && <p id="range-error" role="alert" className="mt-4 text-sm leading-6 font-medium text-red-700 dark:text-red-300">{rangeError}</p>}
      </section>

      {!rangeError && <section aria-labelledby="period-rows" className="mt-10">
        <h2 id="period-rows" className="text-lg font-medium">{t('periodRowsTitle', { from: calendar(from), to: calendar(to) })}</h2>
        {!period
          ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/attendance/period" />
          : period.employees.length === 0
            ? <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('periodEmpty')}</p>
            : (
              <>
                <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
                  {period.employees.map((row) => (
                    // A person and their figures on one line from 640px.
                    <li key={row.employeeId} className="space-y-1 py-3 sm:flex sm:items-baseline sm:justify-between sm:gap-6 sm:space-y-0">
                      <p className="text-base font-medium [overflow-wrap:anywhere]">{row.employeeName}</p>
                      {figures(row)}
                    </li>
                  ))}
                </ul>
                <div className="mt-5 space-y-1 border-t-2 border-accent pt-3 sm:flex sm:items-baseline sm:justify-between sm:gap-6 sm:space-y-0">
                  <p className="text-base font-medium">{t('totals')}</p>
                  {figures(period.totals)}
                </div>
                {/* A plain download navigation, not a fetch: the route's `Content-Disposition` names the file. */}
                <p className="mt-6">
                  <a
                    href={`/api/owner/attendance/export.csv?${new URLSearchParams(query)}`}
                    download
                    className={secondaryButtonClass}
                  >
                    {t('downloadCsv')}
                  </a>
                </p>
              </>
            )}
      </section>}
    </main>
  );
}
