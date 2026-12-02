import motion from '@/modules/scheduling/components/employee/employee-actions.module.css';
import { CalendarBlank, HandPalm } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { secondaryButtonClass } from '@/components/kit/form-styles';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { ClockButton } from '@/modules/attendance/components/employee/clock-button';
import { readMySwaps, readOpenShifts } from '@/modules/scheduling/server/employee-page-read';
import { Hint } from '@/components/onboarding/hint';
import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import { HomeViews } from '@/modules/scheduling/components/employee/home-views';
import { EmployeeShiftExchange } from './shift-exchange';
import { LargeTitle } from '@/components/kit/native/large-title';
import { ShiftsEmptyFirstRun } from '@/components/onboarding/first-run';
import { LoadError } from '@/components/kit/load-error';
import { moduleUnavailablePath } from '@/lib/http/page-read';
import { readMyToday } from '@/modules/attendance/server/employee-page-read';
import { employeeOnboarding } from '@/lib/onboarding/facts';
import { dayFormat, relativeStart, timeFormat } from '@/lib/i18n/dates';
import { pickHint } from '@/lib/onboarding/hint';
import { listMyShifts, type MyShift } from '@/modules/scheduling/server/employee-read';
import { readMyMonthHours } from '@/modules/scheduling/server/employee-month';
import { MonthHours } from '@/modules/scheduling/components/employee/month-hours';
import { WeekStrip, addDays, shiftDate } from '@/modules/scheduling/components/employee/week-strip';
import { OfferMark, pendingOffers } from '@/modules/scheduling/components/employee/offer-mark';
import { SwapWithdraw } from '@/modules/scheduling/components/employee/swap-actions';
import { MiniCalendar } from '@/modules/scheduling/components/employee/mini-calendar';
import { CoverAnswer } from '@/modules/scheduling/components/cover/cover-answer';
import { listMyCoverRequests } from '@/modules/scheduling/server/cover';
import { EmptyState } from '@/components/employee/empty-state';
import { shiftHours } from '@/modules/scheduling/rules/interval';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { SaveShiftSnapshot } from '@/components/pwa/shift-snapshot';
import { sessionCookieName } from '@/lib/auth/http';
import { validateSession } from '@/lib/auth/session';
import { snapshotKey } from '@/lib/pwa/snapshot';
import { getRequestTenantContext } from '@/lib/tenant/context';

type HomeParams = { day?: string | string[]; calendar?: string | string[]; view?: string | string[]; month?: string | string[]; offer?: string | string[] };

export async function generateMetadata({ searchParams }: { searchParams?: Promise<HomeParams> } = {}) {
  const t = await getTranslations((await searchParams)?.view === 'offers' ? 'EmployeeSwaps' : 'EmployeePortal');
  return { title: t('pageTitle') };
}

/** Accepted decision 1 (lib/attendance/clock.ts): a shift opens two hours before its start. */
const CLOCK_IN_LEAD_MS = 2 * 60 * 60 * 1000;

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-[var(--native-radius-small)] text-sm underline decoration-accent underline-offset-4 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/** Location, role and the status label — status is never colour alone — then the manager's note, if any. */
function ShiftFacts({ where, pause, statusLabel, status, struck = false, note = null, noteLabel }: { where: string; pause?: string | null; statusLabel: string; status: string; struck?: boolean; note?: string | null; noteLabel: string }) {
  return (
    <>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{where}</p>
      {pause && <p className={`mt-1 text-sm text-zinc-600 dark:text-zinc-400 ${struck ? 'line-through' : ''}`}>{pause}</p>}
      {/* A struck-through row under its own heading says it twice already; the label stays for screen readers. */}
      <p className={struck ? 'sr-only' : 'mt-2 text-sm font-medium'}>
        <span className="sr-only">{statusLabel}: </span>{status}
      </p>
      {note && (
        <p className="mt-2 max-w-prose text-sm leading-6 whitespace-pre-line [overflow-wrap:anywhere]">
          <span className="font-medium">{noteLabel}: </span>{note}
        </p>
      )}
    </>
  );
}

/** Whose device snapshot this is: tenant and signed-in user, or none. */
async function snapshotKeyFor(request: Pick<Awaited<ReturnType<typeof pageRequest>>, 'cookies'>) {
  const host = await getRequestTenantContext();
  const token = request.cookies.get(sessionCookieName())?.value;
  const user = host.kind === 'tenant' && token ? await validateSession(token) : null;
  return host.kind === 'tenant' && user ? snapshotKey(host.subdomain, user.id) : null;
}

/**
 * The employee's home: personal shifts, and one primary
 * only when there is something to do right now — Clock in inside a shift's
 * window, Clock out while clocked in. Open shifts to claim sit inline, and each
 * later shift can be offered from here. The team calendar is its own tab.
 */
export default async function EmployeePage({ searchParams, tasks = null }: {
  searchParams?: Promise<HomeParams>;
  /** The Tasks line, handed in by the route so scheduling does not reach into Tasks. */
  tasks?: ReactNode;
} = {}) {
  const params = await searchParams;
  if (params?.view === 'offers') return <EmployeeShiftExchange {...params} />;
  const t = await getTranslations('EmployeePortal');
  const coverText = await getTranslations('CoverRequests');
  const attendance = await getTranslations('EmployeeAttendance');
  const onboard = await getTranslations('Onboarding');
  const locale = await getLocale();
  const request = await pageRequest();

  // Every read goes out at once: none needs another's answer, and
  // only the shifts can turn the page away, so they are awaited first.
  const shifts = listMyShifts(request);
  // The rest only adds to the page: any of them failing, or the attendance
  // module being off, leaves the shifts on screen and drops that part.
  const extras = Promise.all([
    Promise.allSettled([readMyToday(), readMySwaps(), readOpenShifts(), readMyMonthHours(request), listMyCoverRequests(request)]),
    employeeOnboarding(request),
    snapshotKeyFor(request).catch(() => null),
  ]);
  // A redirect below leaves `extras` unawaited; its failure must not surface as unhandled.
  extras.catch(() => {});

  // The read is the only statement in the try: `redirect` and `notFound`
  // below signal by throwing, and catching those would swallow the denial path.
  let result: Awaited<ReturnType<typeof listMyShifts>> | null = null;
  try {
    result = await shifts;
  } catch {
    result = null;
  }
  if (result && 'error' in result) {
    if (result.error === 'module_disabled' || result.error === 'subscription_required') redirect(moduleUnavailablePath('scheduling', result.error));
    if (result.error === 'unauthorized') redirect('/login');
    if (result.error === 'forbidden') return <AccessDenied />;
    notFound();
  }
  const [[todaySettled, swapsSettled, openSettled, monthSettled, coverSettled], onboarding, storageKey] = await extras;
  // Asked to cover (ADR 0068): undecided requests of open shifts, answered here.
  const covers = coverSettled.status === 'fulfilled' && 'requests' in coverSettled.value ? coverSettled.value.requests : [];
  const today = todaySettled.status === 'fulfilled' && todaySettled.value && !('error' in todaySettled.value) ? todaySettled.value : null;
  const offerable = new Set(swapsSettled.status === 'fulfilled' && 'shifts' in swapsSettled.value
    ? swapsSettled.value.shifts.map((shift) => shift.id) : []);
  const offers = swapsSettled.status === 'fulfilled' && 'outgoing' in swapsSettled.value ? pendingOffers(swapsSettled.value.outgoing) : {};
  const month = monthSettled.status === 'fulfilled' && !('error' in monthSettled.value) ? monthSettled.value : null;
  const grabs = openSettled.status === 'fulfilled' && 'shifts' in openSettled.value ? openSettled.value.shifts : [];

  const data = result && 'shifts' in result ? result : null;
  const timeZone = data?.timeZone ?? today?.timeZone ?? (openSettled.status === 'fulfilled' && 'timeZone' in openSettled.value ? openSettled.value.timeZone : 'UTC');
  const day = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone });
  const shortDay = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone });
  const time = timeFormat(locale, timeZone);
  const range = (shift: { startsAt: string; endsAt: string }) => `${time.format(new Date(shift.startsAt))}–${time.format(new Date(shift.endsAt))}`;
  // The planned unpaid break and the hours it leaves to be paid (ADR 0059).
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const pause = (shift: MyShift) => shift.breakMinutes
    ? t('breakLine', { minutes: shift.breakMinutes, hours: hours.format(shiftHours(shift)) })
    : null;
  // A cancelled row is a shift the employee no longer works, so it is never the next one.
  const next = data?.shifts.find((shift) => shift.status !== 'cancelled');
  const later = (data?.shifts ?? []).filter((shift) => shift !== next);
  // With no shift ahead, what is left is only cancelled ones: "Later" under
  // "No upcoming shifts" would read as a contradiction.
  const laterTitle = next ? t('laterTitle') : t('cancelledTitle');

  const now = new Date().getTime();
  // The week strip's days and the agenda under it (`?day=`): a day outside the
  // seven on the strip is ignored, so an old link shows the plain week.
  const todayDate = localParts(new Date(now), timeZone).date;
  const requestedDay = params?.day;
  const requestedCalendar = params?.calendar;
  const calendarStart = typeof requestedCalendar === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(requestedCalendar) && requestedCalendar >= todayDate && requestedCalendar <= '9999-11-30' && !Number.isNaN(Date.parse(`${requestedCalendar}T00:00:00Z`)) && new Date(`${requestedCalendar}T00:00:00Z`).toISOString().slice(0, 10) === requestedCalendar ? requestedCalendar : todayDate;
  const weekDates = Array.from({ length: 7 }, (_, index) => addDays(todayDate, index));
  const selected = typeof requestedDay === 'string' && weekDates.includes(requestedDay) ? requestedDay : null;
  const agendaDay = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const live = (data?.shifts ?? []).filter((shift) => shift.status !== 'cancelled');
  const agenda = selected ? live.filter((shift) => shiftDate(shift, timeZone) === selected) : [];
  // The offline page's copy, formatted here because offline has no time zone
  // or messages to format with. A failed read leaves the last good one.
  const snapshot = data && storageKey ? {
    savedAt: new Date(now).toISOString(),
    shifts: (next ? [next, ...later] : []).slice(0, 5).map((shift) => ({
      time: range(shift),
      day: day.format(new Date(shift.startsAt)),
      where: `${shift.locationName} · ${shift.roleName}`,
      status: t(`status_${shift.status}`),
    })),
  } : null;
  const startsIn = next ? relativeStart(locale, new Date(next.startsAt), new Date(now), timeZone) : null;
  const clockable = (today?.shifts ?? []).filter((shift) => shift.entries.length === 0
    && now >= new Date(shift.startsAt).getTime() - CLOCK_IN_LEAD_MS && now < new Date(shift.endsAt).getTime());
  const showClock = !!today && (today.open !== null || clockable.length > 0);
  // Today's own shifts head the page: the clock's, which keep a
  // finished shift and what was clocked on it, and the schedule's, so a shift
  // no phone clock covers still shows its times (`entries` null: nothing to clock).
  const todayShifts = [
    ...(today?.shifts ?? []).map((shift) => ({ ...shift, id: shift.shiftId })),
    ...live.filter((shift) => shiftDate(shift, timeZone) === todayDate && !today?.shifts.some((clocked) => clocked.shiftId === shift.id))
      .map((shift) => ({ ...shift, entries: null })),
  ].sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  const hint = onboarding && pickHint('employeeHome', {
    ...onboarding, clockInShowing: showClock && !today?.open, hasShifts: !!next,
  });
  const clockLabels = { clockIn: t('startShift'), clockOut: attendance('clockOut') };

  const offer = (shift: MyShift) => offers[shift.id] ? <div className="flex items-center gap-3"><OfferMark kind={offers[shift.id].kind} /><SwapWithdraw swapId={offers[shift.id].swapId} context={`${shortDay.format(new Date(shift.startsAt))} ${range(shift)} · ${shift.locationName} · ${shift.roleName}`} /></div> : offerable.has(shift.id) && (
    <Link href={employeeExchangeHref({ offer: shift.id })} className={linkClass}>
      {t('offer')}<span className="sr-only"> {shortDay.format(new Date(shift.startsAt))} {range(shift)}</span>
    </Link>
  );

  return (
    <main>
      <div data-native-stage>
      <LargeTitle title={t('title')} />
      {(todayShifts.length > 0 || showClock) && (
        <section aria-labelledby="today-shift" className="mb-6">
          <h2 id="today-shift" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{t('todayShift')}</h2>
          {todayShifts.length > 0 && (
            <ul className="mt-3 space-y-4 border-l-2 border-accent py-1 pl-5">
              {todayShifts.map((shift) => (
                <li key={shift.id} className={motion.row}>
                  <p className="text-xl font-medium tabular-nums">{range(shift)}</p>
                  <p className="mt-1 text-sm">{`${shift.locationName} · ${shift.roleName}`}</p>
                  {offers[shift.id] && <OfferMark kind={offers[shift.id].kind} />}
                  {/* An open entry is the clock's line below; a closed one stays here. */}
                  {shift.entries?.map((entry) => entry.clockedOutAt && (
                    <p key={entry.id} className="mt-1 text-sm tabular-nums">
                      {attendance('clockedRange', { start: time.format(new Date(entry.clockedInAt)), end: time.format(new Date(entry.clockedOutAt)) })}
                    </p>
                  ))}
                  {shift.entries?.length === 0 && now < new Date(shift.startsAt).getTime() - CLOCK_IN_LEAD_MS && (
                    <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('startFrom', { time: time.format(new Date(new Date(shift.startsAt).getTime() - CLOCK_IN_LEAD_MS)) })}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {showClock && today && (
            <div id="clock-controls" tabIndex={-1} className="mt-5 scroll-mt-6 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
              <ClockButton
                clockedIn={today.open !== null}
                clockInLabel={t('startShift')}
                status={today.open
                  ? attendance('activeSince', { time: time.format(new Date(today.open.clockedInAt)), location: today.open.locationName })
                  : attendance('idle')}
                shifts={clockable.map((shift) => ({ id: shift.shiftId, label: `${range(shift)} · ${shift.locationName}` }))}
                locations={today.locations}
                timeZone={timeZone}
              />
              {hint === 'hintClockIn' && <Hint className="mt-4" text={onboard('hintClockIn', clockLabels)} />}
            </div>
          )}
        </section>
      )}
      <HomeViews />
      {tasks}
      {covers.length > 0 && (
        <section id="cover-requests" aria-labelledby="cover-requests-title" tabIndex={-1} className="mb-6 scroll-mt-6 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
          <h2 id="cover-requests-title" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{coverText('employeeTitle')}</h2>
          <p className="mt-1 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{coverText('employeeHelp')}</p>
          <ul className="mt-3 divide-y divide-zinc-300 dark:divide-zinc-700">
            {covers.map((cover) => (
              <li key={cover.id} className={`${motion.row} py-4`}>
                <p className="text-base font-medium tabular-nums">{day.format(new Date(cover.startsAt))} · {range(cover)}</p>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{cover.locationName} · {cover.roleName}</p>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{coverText('expires', { time: `${shortDay.format(new Date(cover.expiresAt))} ${time.format(new Date(cover.expiresAt))}` })}</p>
                <CoverAnswer requestId={cover.id} status={cover.status === 'accepted' ? 'accepted' : 'pending'} shiftLabel={`${shortDay.format(new Date(cover.startsAt))} ${range(cover)}`} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {snapshot && storageKey && <SaveShiftSnapshot storageKey={storageKey} snapshot={snapshot} />}
      <div className="mb-6 flex flex-wrap gap-3 empty:hidden">
        {/* Only with a shift to offer: the form is not there otherwise, and
            open shifts to claim are already listed below. */}
        {offerable.size > 0 && (
          <Link href={employeeExchangeHref({ offer: 'open' })} className={`${secondaryButtonClass} inline-flex items-center gap-2 text-base`}>
            <HandPalm size={18} {...icon} />{t('swapShift')}
          </Link>
        )}
      </div>
      {hint === 'hintShifts' && <Hint className="mb-6" text={onboard('hintShifts', { offer: t('offer') })} />}

      {data && (
        <div className="mb-8">
          <WeekStrip shifts={live} today={todayDate} selected={selected} timeZone={timeZone} locale={locale} />
          {selected && (
            <section aria-labelledby="day-agenda" className="mt-4">
              <h2 id="day-agenda" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{agendaDay.format(new Date(`${selected}T00:00:00Z`))}</h2>
              {agenda.length === 0
                ? <p className="mt-2 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('dayEmpty')}</p>
                : (
                  <ul className="mt-1 divide-y divide-zinc-300 dark:divide-zinc-700">
                    {agenda.map((shift) => (
                      <li key={shift.id} className={`${motion.row} flex flex-wrap items-baseline justify-between gap-x-4 py-3`}>
                        <span className="text-base font-medium tabular-nums">{range(shift)}</span>
                        <span className="text-sm text-zinc-600 dark:text-zinc-400">{shift.locationName} · {shift.roleName}</span>
                        {offer(shift)}
                      </li>
                    ))}
                  </ul>
                )}
            </section>
          )}
        </div>
      )}

      {!data
        ? <LoadError message={t('loadError')} reload={t('reload')} path="/employee" />
        : !next
          ? onboarding?.firstRun
            ? <ShiftsEmptyFirstRun telegram={onboarding.telegramOffer} />
            : <EmptyState icon={<CalendarBlank {...icon} />} text={t('empty')} action={{ href: '/employee/calendar', label: t('emptyCalendar') }} />
          : (
            <section aria-labelledby="next-shift">
              <h2 id="next-shift" tabIndex={-1} className="scroll-mt-6 text-sm font-medium text-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent dark:text-zinc-400">{t('nextTitle')}</h2>
              <div className="mt-3 border-l-2 border-accent pl-5 py-1">
                <p className="text-3xl font-medium">{range(next)}</p>
                <p className="mt-2 text-base">{day.format(new Date(next.startsAt))}</p>
                <p className="mt-1 text-sm font-medium">{startsIn ? t('startsIn', { when: startsIn }) : t('underWay')}</p>
                <ShiftFacts
                  where={`${next.locationName} · ${next.roleName}`}
                  pause={pause(next)}
                  statusLabel={t('statusLabel')}
                  status={t(`status_${next.status}`)}
                  note={next.note}
                  noteLabel={t('noteLabel')}
                />
                {offer(next)}
              </div>
            </section>
          )}

      {data && month && <MonthHours hours={month} />}

      <MiniCalendar shifts={data?.shifts ?? null} openShifts={openSettled.status === 'fulfilled' && 'shifts' in openSettled.value ? grabs : null} offerableIds={[...offerable]} offers={offers} today={todayDate} start={calendarStart} timeZone={timeZone} locale={locale} />

      {later.length > 0 && (
        <section aria-labelledby="later-shifts" className="mt-10">
          <h2 id="later-shifts" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{laterTitle}</h2>
          <ul className="mt-3 divide-y divide-zinc-300 dark:divide-zinc-700">
            {later.map((shift) => (
              <li key={shift.id} className={`${motion.row} flex flex-wrap items-start justify-between gap-x-4 py-5`}>
                {/* A cancelled shift stays listed so its removal is not silent,
                    but struck through and muted, never read as work ahead. */}
                <div className={shift.status === 'cancelled' ? 'text-zinc-600 dark:text-zinc-400' : undefined}>
                  <p className={`text-base font-medium ${shift.status === 'cancelled' ? 'line-through' : ''}`}>{range(shift)}</p>
                  <p className={`mt-1 text-base ${shift.status === 'cancelled' ? 'line-through' : ''}`}>{day.format(new Date(shift.startsAt))}</p>
                  <ShiftFacts
                    where={`${shift.locationName} · ${shift.roleName}`}
                    pause={pause(shift)}
                    statusLabel={t('statusLabel')}
                    status={t(`status_${shift.status}`)}
                    struck={shift.status === 'cancelled'}
                    note={shift.note}
                    noteLabel={t('noteLabel')}
                  />
                </div>
                {offer(shift)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Unscheduled work stays reachable (§5 clock-in invariant) without being
          a primary: the attendance page asks for the location. */}
      {today && !showClock && (
        <p className="mt-10">
          <Link href="/employee/attendance" className={linkClass}>{t('clockUnscheduled')}</Link>
        </p>
      )}
      </div>
    </main>
  );
}
