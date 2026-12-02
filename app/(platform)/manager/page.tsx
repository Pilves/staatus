import { redirect } from 'next/navigation';
import { readOverviewSettings } from '@/lib/owner/overview';
import { pageRequest } from '@/lib/auth/page-request';
import { getTranslations } from 'next-intl/server';
import { WorkspaceEntry } from '@/components/auth/workspace-entry';
import { ManagerDashboard } from '@/modules/scheduling/components/dashboard/manager-dashboard';
import { LoadError } from '@/components/kit/load-error';
import { requirePageAccess } from '@/lib/auth/page-access';
import { getManagerDashboard } from '@/modules/scheduling/server/dashboard';
import { getCoverageCalendar } from '@/modules/scheduling/server/coverage-calendar';
import { calendarGrid, coverageVenueCookie, parseVenues, validDate } from '@/modules/scheduling/server/coverage-view';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { getRequestTimeZone } from '@/lib/tenant/context';
import { pageRead } from '@/lib/http/page-read';
import { CalendarPromptCard } from '@/modules/scheduling/components/owner/calendar-prompt';
import { readCalendarPrompt } from '@/modules/scheduling/server/calendar/prompt';

export async function generateMetadata() {
  const t = await getTranslations('ManagerDashboard');
  return { title: t('pageTitle') };
}

/**
 * The manager dashboard (the project documentation §3.9), at the path
 * every manager login already lands on
 * (`getWorkspacePath('location_manager')`).
 *
 * Authority is `tenantStaffAccess`: an owner sees every location, a location
 * manager the ones `user_locations` assigns them. A membership with neither
 * falls back to the workspace shell rather than to a denial.
 *
 * It is "Overview" in the owner nav, so its layout wears the owner layout's
 * frame (`OwnerShell`) although it sits outside `app/(platform)/owner`, widened
 * (`data-schedule-view`) for the coverage calendar.
 *
 * The calendar's state is the URL: `view=week` (month otherwise), `date` (the
 * selected day, today otherwise) and `venues` (comma-separated location ids,
 * or `all`; omitted uses the remembered accessible venue, then the first venue).
 */
export default async function ManagerPage({
  searchParams,
}: {
  searchParams?: Promise<{ view?: string | string[]; date?: string | string[]; venues?: string | string[]; home?: string | string[] }>;
}) {
  const t = await getTranslations('ManagerDashboard');
  const query = (await searchParams) ?? {};
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const home = one(query.home) === '1';
  const request = await pageRequest();
  // The door and the Overview choice are asked together; the
  // choice only decides a redirect, and a refused visitor gets the door.
  const [access, overview] = await Promise.all([
    requirePageAccess(['owner', 'location_manager']),
    readOverviewSettings(request).catch(() => null),
  ]);
  if (!access) return <WorkspaceEntry role="location_manager" />;
  // The brand's explicit Home entry opens Overview regardless of the optional
  // navigation preference. Page access and the Scheduling gate still apply.
  if (!home && (!overview || !('overviewEnabled' in overview) || !overview.overviewEnabled)) {
    const params = new URLSearchParams();
    const requested = one(query.date);
    if (validDate(requested)) params.set('date', requested);
    const view = one(query.view);
    if (view === 'week' || view === 'month') params.set('view', view);
    // Preserve the first venue in coverage links; Schedule validates it against
    // the caller's authorised locations before reading any calendar data.
    const venue = one(query.venues)?.split(',')[0];
    if (venue && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(venue)) params.set('venue', venue);
    redirect(`/owner/periods${params.size ? `?${params}` : ''}`);
  }
  const view = one(query.view) === 'week' ? 'week' : 'month';
  const requested = one(query.date);
  // Today on the tenant's calendar, as the dashboard read computes it, so the
  // calendar's window is known without waiting for the dashboard.
  const today = localParts(new Date(), (await getRequestTimeZone()) ?? 'UTC').date;
  const date = validDate(requested) ? requested : today;
  const grid = calendarGrid(view, date, today);
  // The dashboard, the calendar and (owners only: the connection is a business
  // setting, §3.5) the calendar card need none of each other's answers, so the
  // three go out together. A failed card read just leaves the card out.
  const [settled, calendarSettled, prompt] = await Promise.all([
    Promise.allSettled([getManagerDashboard(request)]),
    Promise.allSettled([getCoverageCalendar(request, { from: grid.from, to: grid.to })]),
    access.role === 'owner'
      ? readCalendarPrompt(request).then((result) => ('prompt' in result ? result.prompt : null), () => null)
      : null,
  ]);
  const read = pageRead(settled[0], { moduleId: 'scheduling' });
  if ('denied' in read) return <WorkspaceEntry role="location_manager" />;
  if (!('ok' in read)) {
    return <main><LoadError message={t('loadError')} reload={t('reload')} path={home ? '/manager?home=1' : '/manager'} /></main>;
  }

  const { dashboard } = read.ok;
  const venues = parseVenues(one(query.venues), dashboard.locations.map((l) => l.id), request.cookies.get(coverageVenueCookie)?.value);
  const calendarRead = pageRead(calendarSettled[0]);
  const calendar = 'ok' in calendarRead ? calendarRead.ok.calendar : null;

  return (
    <main data-schedule-view>
      <ManagerDashboard dashboard={dashboard} calendar={calendar} view={view} date={date} venues={venues} home={home} canAddLocation={access.role === 'owner'} notice={<CalendarPromptCard prompt={prompt} />} />
    </main>
  );
}
