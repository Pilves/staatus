import motion from '@/modules/scheduling/components/employee/employee-actions.module.css';
import disclosure from '@/modules/scheduling/components/employee/team-calendar-motion.module.css';
import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import { HomeViews } from '@/modules/scheduling/components/employee/home-views';
import { LargeTitle } from '@/components/kit/native/large-title';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { getLocale, getTranslations } from 'next-intl/server';
import { ArrowsLeftRight, CheckCircle, HandPalm, XCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { EmptyState } from '@/components/employee/empty-state';
import { ClaimButton, OfferShiftForm, SwapResponse, SwapWithdraw } from '@/modules/scheduling/components/employee/swap-actions';
import { OfferMark } from '@/modules/scheduling/components/employee/offer-mark';
import { Panel } from '@/components/kit/panel';
import { buttonClass, secondaryButtonClass } from '@/components/kit/form-kit';
import { LoadError } from '@/components/kit/load-error';
import { employeeOnboarding } from '@/lib/onboarding/facts';
import { readMySwaps, readOpenShifts } from '@/modules/scheduling/server/employee-page-read';
import { pageRead } from '@/lib/http/page-read';
import { listOfferTakers, type SwapView } from '@/modules/scheduling/server/swaps';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';

/** Month exchange under Home, with incoming responses ahead of the calendar. */
export async function EmployeeShiftExchange({ offer, day: requestedDay, month: requestedMonth }: {
  offer?: string | string[]; day?: string | string[]; month?: string | string[];
}) {
  const t = await getTranslations('EmployeeSwaps');
  const locale = await getLocale();

  const request = await pageRequest();
  const [[swapsSettled, openSettled], onboarding] = await Promise.all([
    Promise.allSettled([readMySwaps(), readOpenShifts()]),
    employeeOnboarding(request),
  ]);
  const onboard = await getTranslations('Onboarding');
  const swapsRead = pageRead(swapsSettled, { moduleId: 'scheduling' });
  const openRead = pageRead(openSettled, { moduleId: 'scheduling' });
  if ('denied' in swapsRead || 'denied' in openRead) return <AccessDenied />;

  const mine = 'ok' in swapsRead ? swapsRead.ok : null;
  const open = 'ok' in openRead ? openRead.ok : null;
  const timeZone = mine?.timeZone ?? open?.timeZone ?? 'UTC';
  const day = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone });
  const time = timeFormat(locale, timeZone);
  const when = (from: string, to: string) =>
    `${day.format(new Date(from))} ${time.format(new Date(from))}–${time.format(new Date(to))}`;

  const incoming = [...(mine?.incoming ?? [])].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const outgoing = mine?.outgoing.filter((swap) => swap.status !== 'cancelled') ?? [];
  const offerable = mine?.shifts ?? [];
  const offered = outgoing.filter((swap) => swap.kind === 'swap' && (swap.status === 'pending' || swap.status === 'accepted'));
  const allOpenShifts = open?.shifts ?? [];
  const today = localParts(new Date(), timeZone).date;
  const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1900-01-01' && value <= '9998-12-31' && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  const offerDay = offerable.find((shift) => shift.id === offer);
  const chosen = validDate(requestedDay) ? requestedDay : offerDay ? localParts(new Date(offerDay.startsAt), timeZone).date : today;
  const month = typeof requestedMonth === 'string' && /^\d{4}-\d{2}$/.test(requestedMonth) && validDate(`${requestedMonth}-01`) ? requestedMonth : chosen.slice(0, 7);
  const selectedDay = chosen.startsWith(month) ? chosen : `${month}-01`;
  const first = new Date(`${month}-01T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const monthFor = (delta: number) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + delta, 1)).toISOString().slice(0, 7);
  const dateFor = (n: number) => `${month}-${String(n).padStart(2, '0')}`;
  const covers = (shift: { startsAt: string; endsAt: string }, date: string) => localParts(new Date(shift.startsAt), timeZone).date <= date && localParts(new Date(Date.parse(shift.endsAt) - 1), timeZone).date >= date;
  const openShifts = allOpenShifts.filter((shift) => covers(shift, selectedDay));
  const dayOffered = offered.filter((swap) => covers(swap, selectedDay));
  const dayOffers = offerable.filter((shift) => covers(shift, selectedDay));
  const nothing = mine && open && !incoming.length && !outgoing.length && !offerable.length && !allOpenShifts.length;
  const preselect = typeof offer === 'string' && offerable.some((shift) => shift.id === offer) ? offer : '';
  // Matches leave's create-pattern: the form is the page
  // until an offer exists, then it gates behind a panel so the history reads
  // as the primary content. `?offer=<id>` still opens it directly either way.
  const hasOfferHistory = (mine?.outgoing.length ?? 0) > 0;
  // With an explicit day the originating offer link survives a close. A bookmark
  // with only a shift can return to a different day, where that link is absent.
  const returnRow = preselect && requestedDay === selectedDay && dayOffers.some(shift => shift.id === preselect);
  const offerReturnId = returnRow ? `home-offer-${preselect}` : 'employee-exchange-view';
  const offerParamValue = typeof offer === 'string' ? offer : 'open';
  const offerableOptions = offerable.map((shift) => ({
    id: shift.id,
    label: `${when(shift.startsAt, shift.endsAt)} · ${shift.locationName} · ${shift.roleName}`,
  }));
  const showOffer = offerable.length > 0 && Boolean(preselect || offer === 'open' || (hasOfferHistory && dayOffers.length > 0));
  // Only where the form is: each shift's rules are read to list who can take it.
  const takersRead = showOffer
    ? pageRead((await Promise.allSettled([listOfferTakers(request, offerable.map((shift) => shift.id))]))[0], { moduleId: 'scheduling' })
    : null;
  if (takersRead && 'denied' in takersRead) return <AccessDenied />;
  const takers = takersRead && 'ok' in takersRead ? takersRead.ok.takers : null;
  const colleagueOptions = Object.fromEntries(Object.entries(takers ?? {}).map(([shiftId, people]) =>
    [shiftId, people.map((person) => ({ id: person.id, label: person.name }))]));

  const requestFacts = (swap: SwapView) => (
    <>
      <p className="text-base font-medium tabular-nums">{when(swap.startsAt, swap.endsAt)}</p>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {swap.locationName} · {swap.roleName} · {t(`kind_${swap.kind}`)}
      </p>
      <p className={`mt-2 flex items-center gap-1 text-sm ${swap.status === 'declined' ? 'text-zinc-600 dark:text-zinc-400' : 'font-medium'}`}>
        <span className="sr-only">{t('statusLabel')}: </span>
        {swap.status === 'approved' && <CheckCircle size={14} {...icon} />}
        {swap.status === 'declined' && <XCircle size={14} {...icon} />}
        {t(`status_${swap.status}`)}
      </p>
    </>
  );

  return (
    <main data-requests-stage>
      <LargeTitle title={t('title')} />
      <HomeViews exchange />

      {(!mine || !open || (showOffer && !takers)) && <LoadError message={t('loadError')} reload={t('reload')} path={employeeExchangeHref({ day: requestedDay, month: requestedMonth, offer })} />}
      {nothing && <EmptyState icon={<ArrowsLeftRight {...icon} />} text={onboarding?.firstRun ? onboard('swapsEmpty') : t('empty')} />}

      {incoming.length > 0 && (
        <section aria-labelledby="incoming-swaps" className="mt-6">
          <h2 id="incoming-swaps" className="text-lg font-medium">{t('incomingTitle')}</h2>
          <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
            {incoming.map((swap) => (
              <li key={swap.id} data-swap-id={swap.id} className={`${motion.row} py-5`}>
                {requestFacts(swap)}
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{swap.fromName}</p>
                <div className="mt-4"><SwapResponse swapId={swap.id} canDecline={swap.toName !== null} shiftLabel={when(swap.startsAt, swap.endsAt)} fromName={swap.fromName} /></div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-6 rounded-xl border border-zinc-300 p-4 dark:border-zinc-700" aria-label={t('calendarTitle')}>
        <div className="flex items-center justify-between gap-4">
          <Link className="flex min-h-11 min-w-11 items-center justify-center rounded border px-3 py-2" href={employeeExchangeHref({ month: monthFor(-1) })} aria-label={t('previousMonth')}>‹</Link>
          <h2 className="text-lg font-medium">{new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first)}</h2>
          <Link className="flex min-h-11 min-w-11 items-center justify-center rounded border px-3 py-2" href={employeeExchangeHref({ month: monthFor(1) })} aria-label={t('nextMonth')}>›</Link>
        </div>
        <div className="mt-4 grid grid-cols-7 gap-1 text-center text-xs text-zinc-600 dark:text-zinc-400">
          {Array.from({ length: 7 }, (_, i) => <span key={i}>{new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, i + 1)))}</span>)}
          {Array.from({ length: offset }, (_, i) => <span key={`blank-${i}`} />)}
          {Array.from({ length: count }, (_, i) => {
            const date = dateFor(i + 1);
            const own = offerable.filter((shift) => covers(shift, date)).length + offered.filter((swap) => covers(swap, date)).length;
            const available = allOpenShifts.filter((shift) => covers(shift, date)).length;
            return <div key={date} className="relative"><Link href={employeeExchangeHref({ day: date })} aria-current={date === selectedDay ? 'date' : undefined} aria-label={`${i + 1}, ${date}: ${t('ownCount', { count: own })}, ${t('openCount', { count: available })}`} className={`block min-h-14 rounded-md border p-1 text-left text-sm ${date === selectedDay ? 'border-accent bg-accent/10' : 'border-zinc-200 dark:border-zinc-800'}`}>{i + 1}</Link><span aria-hidden className="pointer-events-none absolute bottom-1 left-1 text-xs">{own > 0 && <span className="text-zinc-700 dark:text-zinc-200">● {own} </span>}{available > 0 && <span className="text-emerald-700 dark:text-emerald-400">● {available}</span>}</span></div>;
          })}
        </div>
        <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-400"><span className="text-zinc-700 dark:text-zinc-200">●</span> {t('calendarOwn')} · <span className="text-emerald-700 dark:text-emerald-400">●</span> {t('calendarOpen')}</p>
      </section>
      <section className="mt-6" aria-label={t('selectedDay')}>
        <h2 className="text-lg font-medium">{new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${selectedDay}T00:00:00Z`))}</h2>
        {!dayOffers.length && !dayOffered.length && !openShifts.length && <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{t('noDayShifts')}</p>}
        {(dayOffered.length > 0 || dayOffers.length > 0) && <h3 className="mt-4 font-medium">{t('calendarOwn')}</h3>}
        {dayOffered.length > 0 && <div><ul>{dayOffered.map((swap) => <li key={swap.id} className={`${motion.row} flex flex-wrap items-center justify-between gap-3 py-3`}><span>{when(swap.startsAt, swap.endsAt)} · {swap.locationName} · {swap.roleName} <OfferMark kind={swap.status === 'pending' && swap.toName === null ? 'offered' : 'pending'} /></span><SwapWithdraw swapId={swap.id} context={`${when(swap.startsAt, swap.endsAt)} · ${swap.locationName} · ${swap.roleName}`} /></li>)}</ul></div>}
        {dayOffers.length > 0 && <div><ul className="divide-y divide-zinc-200 dark:divide-zinc-800">{dayOffers.map((shift) => <li key={shift.id} className={`${motion.row} flex flex-wrap items-center justify-between gap-3 py-3`}><span><span className="tabular-nums">{when(shift.startsAt, shift.endsAt)}</span><br /><span className="text-sm text-zinc-600 dark:text-zinc-400">{shift.locationName} · {shift.roleName}</span></span><Link id={`home-offer-${shift.id}`} className={`${secondaryButtonClass} inline-flex items-center gap-2`} href={employeeExchangeHref({ day: selectedDay, offer: shift.id })}><HandPalm size={18} {...icon} />{t('offerTitle')}</Link></li>)}</ul></div>}
      </section>

      {openShifts.length > 0 && (
        <section aria-labelledby="open-shifts" className="mt-10">
          <h2 id="open-shifts" className="text-lg font-medium">{t('openTitle')}</h2>
          <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
            {openShifts.map((shift) => (
              <li key={shift.id} className="py-5">
                <p className="text-base font-medium tabular-nums">{when(shift.startsAt, shift.endsAt)}</p>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{shift.locationName} · {shift.roleName}</p>
                <div className="mt-4">
                  {shift.claimed
                    ? <p className="text-sm font-medium">{t('awaitingApproval')}</p>
                    : <ClaimButton shiftId={shift.id} context={`${when(shift.startsAt, shift.endsAt)} · ${shift.locationName} · ${shift.roleName}`} />}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showOffer && takers && (
        hasOfferHistory ? (
          <div id="offer-shift" className="mt-10 border-y border-zinc-300 py-8 dark:border-zinc-700">
            <Panel title={t('offerTitle')} trigger={t('offerTitle')} triggerClassName={buttonClass} param="offer" paramValue={offerParamValue} urlReturnFocusId={offerReturnId}>
              <OfferShiftForm key={preselect} inPanel initialShiftId={preselect} shifts={offerableOptions} colleagues={colleagueOptions} />
            </Panel>
          </div>
        ) : (
          <section aria-labelledby="offer-shift-title" id="offer-shift" className="mt-10 border-y border-zinc-300 py-8 dark:border-zinc-700">
            <h2 id="offer-shift-title" className="mb-2 text-lg font-medium">{t('offerTitle')}</h2>
            <OfferShiftForm key={preselect} initialShiftId={preselect} shifts={offerableOptions} colleagues={colleagueOptions} />
          </section>
        )
      )}

      {outgoing.length > 0 && (
        <details className={`${disclosure.disclosure} mt-6`}><summary className="cursor-pointer font-medium">{t('outgoingTitle')} ({outgoing.length})</summary><section aria-labelledby="outgoing-swaps" className="mt-3">
          <h2 id="outgoing-swaps" className="text-lg font-medium">{t('outgoingTitle')}</h2>
          <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
            {outgoing.map((swap) => (
              <li key={swap.id} data-swap-id={swap.id} className={`${motion.row} py-5`}>
                {requestFacts(swap)}
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  {t('offeredTo')}: {swap.toName ?? t('anyColleague')}
                </p>
                {(swap.status === 'pending' || swap.status === 'accepted') && (
                  <div className="mt-4"><SwapWithdraw swapId={swap.id} context={`${when(swap.startsAt, swap.endsAt)} · ${swap.locationName} · ${swap.roleName}`} /></div>
                )}
              </li>
            ))}
          </ul>
        </section></details>
      )}
    </main>
  );
}
