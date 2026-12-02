import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { ArrowLeft, Funnel } from '@phosphor-icons/react/dist/ssr';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { fieldClass, labelClass, secondaryButtonClass, selectClass } from '@/components/kit/form-styles';
import { LoadError } from '@/components/kit/load-error';
import { TipPoolForm } from '@/modules/attendance/components/tip-pool-form';
import { attendanceTimeZone } from '@/modules/attendance/server/page-read';
import { MAX_TIP_PERIOD_DAYS } from '@/modules/attendance/server/tip-split';
import { getTipCandidates, listTipPools } from '@/modules/attendance/server/tips';
import { listLocations } from '@/lib/people/locations';
import { pageRead } from '@/lib/http/page-read';
import { formatDateRange, formatMoment } from '@/lib/i18n/dates';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { ownerAccess } from '@/lib/auth/owner-access';

export async function generateMetadata() {
  const t = await getTranslations('OwnerTips');
  return { title: t('pageTitle') };
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const rangeCodes = { invalid_request: 'rangeInvalid', range_reversed: 'rangeReversed', range_future: 'rangeFuture', range_too_long: 'rangeTooLong' } as const;

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Attendance → Tips (§3b.7): pick a location and an inclusive range of dates,
 * see who clocked how long there, type the tips and the kitchen share, tick
 * the kitchen, calculate, save. Below it, the splits already saved. The
 * filters are plain GET parameters like the period page; the form is the only
 * client leaf, and it remounts with that location's defaults whenever the
 * location or the dates change.
 */
export default async function OwnerTipsPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const t = await getTranslations('OwnerTips');
  const locale = await getLocale();
  const request = await pageRequest();
  const params = await searchParams;

  const [locationsSettled, historySettled] = await Promise.allSettled([listLocations(request), listTipPools(request)]);
  const locationsRead = pageRead(locationsSettled);
  const historyRead = pageRead(historySettled, { moduleId: 'attendance' });
  if ('denied' in locationsRead || 'denied' in historyRead) return <AccessDenied />;
  const locations = 'ok' in locationsRead ? locationsRead.ok.locations : null;
  const history = 'ok' in historyRead ? historyRead.ok.pools : null;
  const requestedKiosk = one(params.kioskLocation);
  const kioskOwner = requestedKiosk ? await ownerAccess(request) : null;
  const kioskLocation = kioskOwner && !('error' in kioskOwner) && locations?.some(place => place.id === requestedKiosk) ? requestedKiosk : undefined;

  const requested = one(params.locationId);
  const locationId = requested ?? locations?.[0]?.id;
  const zone = await attendanceTimeZone(request);
  const today = localParts(new Date(), zone ?? 'UTC').date;
  const from = one(params.from)?.match(isoDate)?.[0] ?? today;
  const to = one(params.to)?.match(isoDate)?.[0] ?? today;

  const [candidatesSettled] = locationId
    ? await Promise.allSettled([getTipCandidates(request, { locationId, from, to })])
    : [null];
  const refusedCode = candidatesSettled?.status === 'fulfilled' && 'error' in candidatesSettled.value
    ? candidatesSettled.value.error : null;
  const rangeError = refusedCode !== null && refusedCode in rangeCodes
    ? t(rangeCodes[refusedCode as keyof typeof rangeCodes], { days: MAX_TIP_PERIOD_DAYS }) : null;
  const candidatesRead = candidatesSettled && !rangeError ? pageRead(candidatesSettled, { moduleId: 'attendance' }) : null;
  if (candidatesRead && 'denied' in candidatesRead) return <AccessDenied />;
  const candidates = candidatesRead && 'ok' in candidatesRead ? candidatesRead.ok : null;

  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  const typedPercent = (points: number) => {
    const text = String(points / 100);
    return locale === 'en' ? text : text.replace('.', ',');
  };

  return (
    <main>
      <Link href={`/owner/attendance${locationId ? `?locationId=${locationId}` : ''}`}
        aria-label={t('dayLink')} title={t('dayLink')}
        className="mb-2 inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
        <ArrowLeft size={20} {...icon} />
      </Link>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      {kioskLocation && <p><Link href={`/owner/setup?section=locations&location=${encodeURIComponent(kioskLocation)}&kioskStep=enrol`} className={linkClass}>{t('continueKiosk')}</Link></p>}

      {locations !== null && locations.length === 0
        ? <p className="mt-10 text-base leading-7">{t('noLocations')}</p>
        : (
          <section aria-labelledby="tips-filter" className="mt-10">
            <h2 id="tips-filter" className="mb-6 text-lg font-medium">{t('filterTitle')}</h2>
            <form method="get" className="flex flex-wrap items-end gap-4">
              {kioskLocation && <input type="hidden" name="kioskLocation" value={kioskLocation} />}
              <div className="min-w-48 flex-1 space-y-2">
                <label className={labelClass} htmlFor="locationId">{t('location')}</label>
                <select id="locationId" name="locationId" defaultValue={locationId ?? ''} required className={selectClass}>
                  {(locations ?? []).map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
                </select>
              </div>
              <div className="min-w-40 flex-1 space-y-2">
                <label className={labelClass} htmlFor="from">{t('from')}</label>
                <input id="from" name="from" type="date" defaultValue={from} max={today}
                  aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} className={fieldClass} />
              </div>
              <div className="min-w-40 flex-1 space-y-2">
                <label className={labelClass} htmlFor="to">{t('to')}</label>
                <input id="to" name="to" type="date" defaultValue={to} max={today}
                  aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} className={fieldClass} />
              </div>
              <button type="submit" className={`${secondaryButtonClass} inline-flex items-center gap-2`}><Funnel size={18} {...icon} />{t('apply')}</button>
            </form>
            {rangeError && <p id="range-error" role="alert" className="mt-4 text-sm leading-6 font-medium text-red-700 dark:text-red-300">{rangeError}</p>}
          </section>
        )}

      {locationId && !rangeError && (
        <section aria-labelledby="tips-people" className="mt-10">
          {!candidates
            ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/attendance/tips" />
            : (
              <>
                <h2 id="tips-people" className="text-lg font-medium [overflow-wrap:anywhere]">
                  {t('peopleTitle', { location: candidates.location.name, range: formatDateRange(locale, candidates.from, candidates.to) })}
                </h2>
                {candidates.openEntries.length > 0 && (
                  <p className="mt-4 max-w-prose text-sm leading-6 font-medium text-red-700 dark:text-red-300">
                    {t('openWarning', { names: candidates.openEntries.join(', ') })}
                  </p>
                )}
                {candidates.people.length === 0
                  ? <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('nobody')}</p>
                  : (
                    <TipPoolForm
                      key={`${candidates.location.id}.${candidates.from}.${candidates.to}`}
                      locationId={candidates.location.id}
                      from={candidates.from}
                      to={candidates.to}
                      people={candidates.people}
                      kitchenEmployeeIds={candidates.kitchenEmployeeIds}
                      kitchenPercent={typedPercent(candidates.kitchenBasisPoints)}
                      lastUsed={candidates.lastUsed}
                      kioskLocation={kioskLocation}
                    />
                  )}
              </>
            )}
        </section>
      )}

      <section aria-labelledby="tips-history" className="mt-12">
        <h2 id="tips-history" className="text-lg font-medium">{t('historyTitle')}</h2>
        {!history
          ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/attendance/tips" />
          : history.length === 0
            ? <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('historyEmpty')}</p>
            : (
              <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
                {history.map((pool) => {
                  const when = formatMoment(locale, new Date(pool.savedAt), zone ?? 'UTC');
                  return (
                    <li key={pool.id} className="space-y-1 py-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                        <Link href={`/owner/attendance/tips/${pool.id}`} className={`${linkClass} text-base font-medium`}>
                          {formatDateRange(locale, pool.from, pool.to)}
                        </Link>
                        <span className="text-base font-medium tabular-nums">{money.format(pool.totalCents / 100)}</span>
                      </div>
                      <p className="text-sm text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">
                        {pool.locationName} · {t('historySplit', {
                          kitchen: percent.format(pool.kitchenBasisPoints / 10_000),
                          staff: percent.format((10_000 - pool.kitchenBasisPoints) / 10_000),
                        })}
                      </p>
                      <p className="text-sm text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">
                        {pool.savedBy ? t('savedBy', { who: pool.savedBy, when }) : t('savedAt', { when })}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
      </section>
    </main>
  );
}
