import { pageRequest } from '@/lib/auth/page-request';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { moduleUnavailablePath } from '@/lib/http/page-read';
import { readMyAvailability } from '@/modules/scheduling/server/employee-availability';
import { readMySwaps } from '@/modules/scheduling/server/employee-page-read';
import { listMyShifts } from '@/modules/scheduling/server/employee-read';
import { listTeamCalendar, TEAM_CALENDAR_DAYS } from '@/modules/scheduling/server/team-calendar';
import { monthWindow, parseMonth, teamCalendarView } from '@/modules/scheduling/server/team-calendar-view';
import { pendingOffers } from '@/modules/scheduling/components/employee/offer-mark';
import { readCompact, readLayout, TeamCalendar } from '@/modules/scheduling/components/employee/team-calendar';

export async function generateMetadata() {
  const t = await getTranslations('EmployeePortal');
  return { title: t('calendarPageTitle') };
}

/** `YYYY-MM` of an instant in the tenant's zone. */
const monthIn = (timeZone: string, at: Date) =>
  new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone }).format(at).slice(0, 7);

/**
 * The portal's Calendar tab: the team's published shifts (§3.8 "Team calendar"),
 * or only the employee's own under `?view=personal`; `?month=YYYY-MM` shows
 * that whole month instead of the four weeks from today. The month grid with
 * no month picked opens on the month of the employee's next shift, else this
 * month.
 */
export default async function EmployeeCalendarPage({ searchParams }: { searchParams: Promise<{ view?: string | string[]; position?: string | string[]; month?: string | string[] }> }) {
  const t = await getTranslations('EmployeePortal');
  const locale = await getLocale();
  const query = await searchParams;
  const personal = query.view === 'personal';
  const layout = await readLayout();
  const inAddress = parseMonth(query.month);
  const defaultMonth = !inAddress && layout === 'month';
  const request = await pageRequest();
  // Offer links on the employee's own shifts only add to the grid. They need
  // nothing from the calendar reads, so they go out with them.
  const extras = Promise.allSettled([readMySwaps(), readMyAvailability(request)]);

  // `redirect` and `notFound` signal by throwing, so they stay outside the try.
  let result: Awaited<ReturnType<typeof listTeamCalendar>> | null = null;
  // The month layout always shows a whole month: the one picked, else the one
  // with the employee's next shift (the home's "next": the first not cancelled),
  // else this month, both in the tenant's zone.
  let month = inAddress;
  let settled = false;
  try {
    if (defaultMonth) {
      // A failed or refused read only loses the default: the team read below answers for access.
      const mine = await listMyShifts(request).catch(() => null);
      if (mine && 'shifts' in mine) {
        const next = mine.shifts.find((shift) => shift.status !== 'cancelled');
        month = monthIn(mine.timeZone, next ? new Date(next.startsAt) : new Date());
        settled = true;
      } else month = new Date().toISOString().slice(0, 7);
    }
    result = await listTeamCalendar(request, month ? monthWindow(month) : undefined);
    // Without the employee's read the zone comes from the team read: UTC may not be past a month edge the tenant is.
    const local = result && !('error' in result) && defaultMonth && !settled
      ? monthIn(result.timeZone, new Date())
      : month;
    if (local && local !== month) {
      month = local;
      result = await listTeamCalendar(request, monthWindow(month));
    }
  } catch {
    result = null;
  }
  if (result && 'error' in result) {
    if (result.error === 'module_disabled' || result.error === 'subscription_required') redirect(moduleUnavailablePath('scheduling', result.error));
    if (result.error === 'unauthorized') redirect('/login');
    if (result.error === 'forbidden') return <AccessDenied />;
    notFound();
  }
  const [swaps, availability] = await extras;
  const blockedDates = availability.status === 'fulfilled' && 'availability' in availability.value ? availability.value.availability.blockedDates : [];
  const entries = availability.status === 'fulfilled' && 'availability' in availability.value ? availability.value.availability.entries : [];
  const offerable = new Set(swaps.status === 'fulfilled' && 'shifts' in swaps.value ? swaps.value.shifts.map((shift) => shift.id) : []);
  const team = result ? teamCalendarView(result, new Date(), TEAM_CALENDAR_DAYS, locale, {
    personal,
    position: typeof query.position === 'string' ? query.position : undefined,
    month: month ?? undefined,
  }) : null;

  return (
    // The schedule width: a week of day columns needs more than the portal's column.
    <main data-schedule-view>
      <h1 className="sr-only">{t('calendarTitle')}</h1>
      {!result || !team
        ? <LoadError message={t('calendarLoadError')} reload={t('reload')} path="/employee/calendar" />
        // An empty month still renders the calendar, so the month picker is
        // there to leave it; the calendar says what is empty.
        : <TeamCalendar {...team} month={month} monthInAddress={Boolean(inAddress)} compact={await readCompact()} layout={layout} display={result.display} holidays={result.holidays} shortenedDays={result.shortenedDays} personal={personal} offerable={offerable} offers={swaps.status === 'fulfilled' && 'outgoing' in swaps.value ? pendingOffers(swaps.value.outgoing) : {}} timeZone={result.timeZone} locale={locale} data={result} entries={entries} blockedDates={blockedDates} />}
    </main>
  );
}
