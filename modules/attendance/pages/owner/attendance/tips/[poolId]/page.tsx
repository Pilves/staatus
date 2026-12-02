import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { attendanceTimeZone } from '@/modules/attendance/server/page-read';
import { getTipPool } from '@/modules/attendance/server/tips';
import { ownerAccess } from '@/lib/auth/owner-access';
import { uuidPattern } from '@/lib/people/input';
import { listLocations } from '@/lib/people/locations';
import { pageRead } from '@/lib/http/page-read';
import { formatDateRange, formatMoment } from '@/lib/i18n/dates';

export async function generateMetadata() {
  const t = await getTranslations('OwnerTips');
  return { title: t('detailPageTitle') };
}

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * One saved split, read-only, exactly as it was calculated (§3b.7): the stored
 * minutes and cents, never recomputed. Names are read from the employee row,
 * so an erased person reads as the anonymised name.
 */
export default async function OwnerTipPoolPage({ params, searchParams }: {
  params: Promise<{ poolId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('OwnerTips');
  const locale = await getLocale();
  const request = await pageRequest();
  const { poolId } = await params;
  const { saved, kioskLocation } = await searchParams;

  const [settled] = await Promise.allSettled([getTipPool(request, poolId)]);
  const read = pageRead(settled, { moduleId: 'attendance' });
  if ('denied' in read) return <AccessDenied />;
  const pool = 'ok' in read ? read.ok.pool : null;
  const kioskOwner = typeof kioskLocation === 'string' && uuidPattern.test(kioskLocation) ? await ownerAccess(request) : null;
  const kioskLocations = kioskOwner && !('error' in kioskOwner) ? await listLocations(request).catch(() => null) : null;
  const continueKiosk = kioskLocations && 'locations' in kioskLocations && typeof kioskLocation === 'string' && kioskLocations.locations.some(place => place.id === kioskLocation) ? kioskLocation : undefined;
  const zone = await attendanceTimeZone(request);

  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  const duration = (minutes: number) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return [...(h ? [t('hours', { h })] : []), ...(m || !h ? [t('minutes', { m })] : [])].join(' ');
  };

  return (
    <main>
      <p>
        <Link href={`/owner/attendance/tips${pool ? `?${new URLSearchParams({ locationId: pool.locationId, ...(continueKiosk ? { kioskLocation: continueKiosk } : {}) })}` : ''}`} className={linkClass}>{t('backToTips')}</Link>
      </p>
      {continueKiosk && <p><Link href={`/owner/setup?section=locations&location=${encodeURIComponent(continueKiosk)}&kioskStep=enrol`} className={linkClass}>{t('continueKiosk')}</Link></p>}
      {!pool
        ? <LoadError message={t('loadError')} reload={t('reload')} path={`/owner/attendance/tips/${poolId}`} />
        : (
          <>
            <h1 className="mt-4 text-3xl font-medium text-balance">
              {t('detailTitle', { range: formatDateRange(locale, pool.from, pool.to) })}
            </h1>
            {saved === '1' && <p role="status" className="mt-4 text-base font-medium">{t('savedNotice')}</p>}
            <p className="mt-3 text-base leading-7 [overflow-wrap:anywhere]">
              {t('detailSummary', { location: pool.locationName, total: money.format(pool.totalCents / 100) })}
            </p>
            <p className="mt-1 text-sm text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">
              {pool.savedBy
                ? t('savedBy', { who: pool.savedBy, when: formatMoment(locale, new Date(pool.savedAt), zone ?? 'UTC') })
                : t('savedAt', { when: formatMoment(locale, new Date(pool.savedAt), zone ?? 'UTC') })}
            </p>
            <p className="mt-3 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('snapshotNote')}</p>

            <div className="mt-8 space-y-8">
              {(['kitchen', 'staff'] as const).map((group) => {
                const members = pool.allocations.filter((row) => row.group === group);
                const cents = group === 'kitchen' ? pool.kitchenCents : pool.staffCents;
                return (
                  <section key={group} aria-labelledby={`group-${group}`} className="space-y-2">
                    <h2 id={`group-${group}`} className="text-lg font-medium">{t(`group_${group}`)}</h2>
                    <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
                      {t('groupSubtotal', { amount: money.format(cents / 100), percent: percent.format(cents / pool.totalCents) })}
                    </p>
                    {members.length === 0
                      ? <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('groupEmpty')}</p>
                      : (
                        <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
                          {members.map((row) => (
                            <li key={row.employeeId} className="flex items-start justify-between gap-4 py-3">
                              <div className="min-w-0">
                                <p className="text-base [overflow-wrap:anywhere]">{row.name}</p>
                                <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
                                  {duration(row.minutes)} · {t('shareOfPool', { percent: percent.format(row.amountCents / pool.totalCents) })}
                                </p>
                              </div>
                              <p className="shrink-0 text-base font-medium tabular-nums">{money.format(row.amountCents / 100)}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                  </section>
                );
              })}
              <p className="flex justify-between gap-4 border-t-2 border-accent pt-3 text-base font-medium tabular-nums">
                <span>{t('totalLabel')}</span><span>{money.format(pool.totalCents / 100)}</span>
              </p>
            </div>
          </>
        )}
    </main>
  );
}
