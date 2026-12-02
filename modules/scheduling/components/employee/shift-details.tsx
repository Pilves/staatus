'use client';

import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import Link from 'next/link';
import { useRef, type CSSProperties, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import type { TeamShift } from '@/modules/scheduling/server/team-calendar';
import { OfferMark, type PendingOffer } from './offer-mark';
import { SwapWithdraw } from './swap-actions';
import styles from './shift-details.module.css';

/**
 * An employee's shift is always inspectable; offering it is a separate action.
 * One already offered stays here, marked, with Withdraw instead.
 */
export function ShiftDetails({ shift, offerable, offer, locale, timeZone, day, className, style, children }: {
  shift: TeamShift; offerable: boolean; offer?: PendingOffer; locale: string; timeZone: string; day: string;
  className: string; style?: CSSProperties; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const t = useTranslations('VisualReviewFollowup');
  const calendar = useTranslations('EmployeeTeamCalendar');
  const date = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  const time = timeFormat(locale, timeZone);
  return <>
    <button type="button" style={style} className={`${className} ${styles.trigger} relative z-10 min-h-11 w-full touch-manipulation focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`} onClick={() => dialog.current?.showModal()}><span className="sr-only">{t('shiftOpen', { day: date, time: `${time.format(new Date(shift.startsAt))}–${time.format(new Date(shift.endsAt))}` })} </span>{children}{offer && <OfferMark kind={offer.kind} chip />}</button>
    <dialog ref={dialog} aria-label={t('shiftTitle')} className={`${styles.dialog} m-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-zinc-300 bg-zinc-50 p-5 text-zinc-950 shadow-xl backdrop:bg-black/50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50`}>
      <h3 className="text-lg font-semibold">{t('shiftTitle')}</h3>
      <p className="mt-3">{date}</p>
      <p className="tabular-nums">{time.format(new Date(shift.startsAt))}–{time.format(new Date(shift.endsAt))}</p>
      <dl className="mt-3 space-y-1 text-sm">
        <div><dt className="inline font-semibold">{t('shiftRole')}: </dt><dd className="inline">{shift.roleName}</dd></div>
        <div><dt className="inline font-semibold">{t('shiftLocation')}: </dt><dd className="inline">{shift.locationName}</dd></div>
      </dl>
      {shift.note && <div className="mt-3 text-sm"><p className="font-semibold">{t('shiftNote')}</p><p className="whitespace-pre-wrap">{shift.note}</p></div>}
      {shift.breakMinutes && <p className="mt-2 text-sm">{t('shiftBreak', { minutes: shift.breakMinutes })}</p>}
      {offer && <p className="mt-3"><OfferMark kind={offer.kind} /></p>}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        {offer && <SwapWithdraw swapId={offer.swapId} context={`${date} ${time.format(new Date(shift.startsAt))}–${time.format(new Date(shift.endsAt))} · ${shift.locationName} · ${shift.roleName}`} />}
        {offerable && <Link href={employeeExchangeHref({ offer: shift.id })} className="inline-flex min-h-11 items-center rounded-md bg-accent px-3 font-medium text-[var(--on-accent)]">{t('shiftOffer')}</Link>}
        <button type="button" onClick={() => dialog.current?.close()} className="min-h-11 rounded-md px-3 underline focus-visible:outline-2 focus-visible:outline-accent">{calendar('close')}</button>
      </div>
    </dialog>
  </>;
}
