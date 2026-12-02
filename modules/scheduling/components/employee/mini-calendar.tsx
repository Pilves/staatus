import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import { OfferMark, type PendingOffer } from './offer-mark';
import { SwapWithdraw } from './swap-actions';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import { localParts } from '@/modules/scheduling/rules/zoned';
import type { MyShift } from '@/modules/scheduling/server/employee-read';
import type { OpenShift } from '@/modules/scheduling/server/open-shifts';
import { addDays } from './week-strip';
import { ClaimButton } from './swap-actions';
import { MiniCalendarDismiss } from './mini-calendar-dismiss';
import motion from './team-calendar-motion.module.css';

/** A shift appears on every local date it overlaps, including overnight work. */
function coversDate(shift: { startsAt: string; endsAt: string }, date: string, timeZone: string) {
  const first = localParts(new Date(shift.startsAt), timeZone).date;
  const last = localParts(new Date(new Date(shift.endsAt).getTime() - 1), timeZone).date;
  return first <= date && date <= last;
}

export async function MiniCalendar({ shifts, openShifts, offerableIds, offers = {}, today, start, timeZone, locale }: {
  shifts: MyShift[] | null; openShifts: OpenShift[] | null; offerableIds: string[]; offers?: Record<string, PendingOffer>; today: string; start: string; timeZone: string; locale: string;
}) {
  const t = await getTranslations('EmployeePortal');
  const swaps = await getTranslations('EmployeeSwaps');
  const dates = Array.from({ length: 28 }, (_, i) => addDays(start, i));
  const utc = (date: string) => new Date(`${date}T00:00:00Z`);
  const longDate = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const weekday = dayFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const time = timeFormat(locale, timeZone);
  const range = (shift: { startsAt: string; endsAt: string }) => `${time.format(new Date(shift.startsAt))}–${time.format(new Date(shift.endsAt))}`;
  const available = openShifts ?? [];
  const previous = addDays(start, -28) < today ? today : addDays(start, -28);
  const next = addDays(start, 28);

  return <MiniCalendarDismiss rangeKey={start}><section aria-labelledby="mini-calendar-heading" className="mt-10">
    <div className="flex flex-wrap items-baseline justify-between gap-3">
      <h2 id="mini-calendar-heading" className="text-base font-medium">{t('miniCalendarTitle')}</h2>
      <span className="font-mono text-xs text-zinc-600 dark:text-zinc-400">{longDate.format(utc(dates[0]))} – {longDate.format(utc(dates[27]))}</span>
    </div>
    <nav aria-label={t('miniCalendarNavigation')} className="mt-3 flex gap-4 text-sm">
      {start > today && <Link href={`/employee?calendar=${previous}`} scroll={false} className="underline underline-offset-4">{t('miniCalendarPrevious')}</Link>}
      {next <= '9999-11-30' && <Link href={`/employee?calendar=${next}`} scroll={false} className="underline underline-offset-4">{t('miniCalendarNext')}</Link>}
    </nav>
    <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-zinc-700 dark:text-zinc-300">
      <span><span aria-hidden className="mr-2 inline-block h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-400" />{t('miniCalendarWorking')}</span>
      <span><span aria-hidden className="mr-2 inline-block h-2 w-2 rounded-full bg-amber-600 dark:bg-amber-400" />{t('upForGrabsTitle')}</span>
    </div>
    {openShifts === null && <p role="status" className="mt-3 text-sm">{t('miniCalendarOpenUnavailable')}</p>}
    {shifts === null && <p role="status" className="mt-3 text-sm">{t('miniCalendarWorkUnavailable')}</p>}
    <div className="mt-4 grid grid-cols-7 gap-1">
      {dates.map((date, index) => {
        const working = shifts?.filter(shift => shift.status !== 'cancelled' && coversDate(shift, date, timeZone)) ?? [];
        const open = available.filter(shift => coversDate(shift, date, timeZone));
        const claimable = open.filter(shift => !shift.claimed);
        const label = longDate.format(utc(date));
        return <details key={date} data-mini-calendar-date={date} className={`${motion.disclosure} relative min-w-0`}>
          <summary aria-label={`${label}: ${shifts === null ? t('miniCalendarWorkUnavailable') : t('miniCalendarWorkingCount', { count: working.length })}, ${openShifts === null ? t('miniCalendarOpenUnavailable') : t('miniCalendarOpenCount', { count: claimable.length })}${open.some(shift => shift.claimed) ? `, ${swaps('awaitingApproval')}` : ''}`} className={`${motion.dayTrigger} flex min-h-16 cursor-pointer list-none flex-col items-center justify-center gap-1 rounded-md bg-zinc-100 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:bg-zinc-900`}>
            {index < 7 && <span aria-hidden className="text-xs text-zinc-600 dark:text-zinc-400">{weekday.format(utc(date))}</span>}
            <span aria-hidden className="font-mono tabular-nums">{Number(date.slice(8))}</span>
            <span aria-hidden className="flex h-2 items-center gap-1">{working.length > 0 && <span className="h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-400" />}{claimable.length > 0 && <span className="h-2 w-2 rounded-full bg-amber-600 dark:bg-amber-400" />}</span>
          </summary>
          <div className={`absolute top-full z-20 w-56 rounded-md border border-zinc-300 bg-zinc-50 p-3 text-sm shadow-lg dark:border-zinc-700 dark:bg-zinc-950 ${index % 7 > 3 ? 'right-0' : 'left-0'}`}>
            <p className="font-medium">{label}</p>
            {working.map(shift => <div key={shift.id} className="mt-2"><p>{t('miniCalendarWorking')} · {range(shift)} · {shift.locationName} · {shift.roleName}</p>{offers[shift.id] && <><OfferMark kind={offers[shift.id].kind} /><SwapWithdraw swapId={offers[shift.id].swapId} context={`${label} ${range(shift)} · ${shift.locationName} · ${shift.roleName}`} /></>}{offerableIds.includes(shift.id) && <Link href={employeeExchangeHref({ offer: shift.id })} className="inline-flex min-h-11 items-center text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('offer')}<span className="sr-only"> {label} {range(shift)}</span></Link>}</div>)}
            {open.map(shift => <div key={shift.id} className="mt-3 space-y-2"><p>{t('upForGrabsTitle')} · {range(shift)} · {shift.locationName} · {shift.roleName}</p>{shift.claimed ? <p>{swaps('awaitingApproval')}</p> : <ClaimButton shiftId={shift.id} context={`${label} ${range(shift)} · ${shift.locationName} · ${shift.roleName}`} />}</div>)}
            {!working.length && !open.length && shifts !== null && openShifts !== null && <p className="mt-2 text-zinc-600 dark:text-zinc-400">{t('miniCalendarEmpty')}</p>}
          </div>
        </details>;
      })}
    </div>
    <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">{t('miniCalendarKeyboard')}</p>
  </section></MiniCalendarDismiss>;
}
