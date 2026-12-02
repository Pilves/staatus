import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { listLocations } from '@/lib/people/locations';
import { listRoles } from '@/lib/people/roles';
import { listSchedulingRoster } from '@/lib/people/roster';
import { isoDateValue } from '@/lib/people/input';
import { selectedVenue } from '@/modules/scheduling/server/venue-selection';
import { periodListToday } from '@/modules/scheduling/server/period-list-context';
import { getCalendar } from '@/modules/scheduling/server/calendar-read';
import { scheduleDates } from '@/modules/scheduling/server/calendar-view';
import { CalendarWorkspace } from '@/modules/scheduling/components/schedule/calendar-workspace';
import { CalendarLive } from '@/modules/scheduling/components/schedule/calendar-live';
import { calendarRevision } from '@/modules/scheduling/server/calendar-revision';
import { ScheduleRequestsAndHours } from '@/modules/scheduling/components/dashboard/requests-and-hours';
import { pageRead } from '@/lib/http/page-read';
import { CalendarPromptCard } from '@/modules/scheduling/components/owner/calendar-prompt';
import { readCalendarPrompt } from '@/modules/scheduling/server/calendar/prompt';
import { employeeAccess } from '@/lib/auth/employee-access';
import { ownerAccess } from '@/lib/auth/owner-access';
export async function generateMetadata() {
  return { title: (await getTranslations('ScheduleCalendar'))('title') };
}
export default async function OwnerPeriodsPage({
  searchParams,
}: {
  searchParams?: Promise<{
    venue?: string;
    date?: string;
    view?: string;
    create?: string;
  }>;
}) {
  const t = await getTranslations('ScheduleCalendar');
  const request = await pageRequest();
  const query = await searchParams;
  const settled = await Promise.allSettled([
    listLocations(request),
    listRoles(request),
    listSchedulingRoster(request),
    periodListToday(request),
  ]);
  const locationsRead = pageRead(settled[0]),
    rolesRead = pageRead(settled[1]),
    peopleRead = pageRead(settled[2]);
  if (
    'denied' in locationsRead ||
    'denied' in rolesRead ||
    'denied' in peopleRead
  )
    return <AccessDenied />;
  const error = (
    <main>
      <h1>{t('title')}</h1>
      <LoadError
        message={t('loadError')}
        reload={t('reload')}
        path="/owner/periods"
      />
    </main>
  );
  if (
    !('ok' in locationsRead) ||
    !('ok' in rolesRead) ||
    !('ok' in peopleRead) ||
    settled[3].status !== 'fulfilled' ||
    !settled[3].value
  )
    return error;
  const locations = locationsRead.ok.locations;
  const isOwner = 'businessId' in await ownerAccess(request);
  const venue = selectedVenue(
    query?.venue ?? query?.create,
    locations.map((l) => l.id),
    request.cookies.get('schedule_venues')?.value,
  );
  if (!venue)
    return (
      <main>
        <h1>{t('title')}</h1>
        <p>{t(isOwner ? 'noVenues' : 'noVenuesManager')}</p>
        {isOwner && <Link href="/owner/setup?section=locations&add=location">{t('addVenue')}</Link>}
      </main>
    );
  const parsed = isoDateValue.safeParse(query?.date);
  const today = settled[3].value,
    date = parsed.success ? parsed.data : today,
    view = query?.view === 'week' ? 'week' : 'month';
  const { from, to } = scheduleDates(date, view);
  // Before the calendar: a write landing between the two reads then
  // shows as a change on the next check, never as none. A failed read only
  // leaves the page without live updates.
  const revision = await calendarRevision(request, venue, date, view).then(
    (result) => ('revision' in result ? result.revision : null),
    () => null,
  );
  const read = pageRead(
    await Promise.resolve(getCalendar(request, venue, from, to)).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason) => ({ status: 'rejected' as const, reason }),
    ),
    { moduleId: 'scheduling' },
  );
  if ('denied' in read) return <AccessDenied />;
  if (!('ok' in read)) return error;
  // Schedule is where the owner lands, so the Connect card lives here as well
  // as on the optional Overview (§3.5). `readCalendarPrompt` refuses managers;
  // a refusal or failure just leaves the card out.
  const prompt = await readCalendarPrompt(request).then(
    (result) => ('prompt' in result ? result.prompt : null),
    () => null,
  );
  // Only me needs the viewer's own person record; without one the toggle is left out.
  const self = await employeeAccess(request).then(
    (result) => ('error' in result ? undefined : result.employeeId),
    () => undefined,
  );
  return (
    <main data-schedule-view>
      <CalendarPromptCard prompt={prompt} />
      <CalendarWorkspace
        key={venue}
        managementActions={<ScheduleRequestsAndHours />}
        data={read.ok.calendar}
        venue={venue}
        locations={locations.map((l) => ({ id: l.id, name: l.name, accountingPeriodWeeks: l.accountingPeriodWeeks }))}
        roles={rolesRead.ok.roles.map((r) => ({ id: r.id, name: r.name }))}
        canOrderRoles={isOwner}
        people={peopleRead.ok.employees.filter((p) =>
          p.locationIds.includes(venue),
        )}
        date={date}
        view={view}
        today={today}
        self={self}
      />
      {revision && <CalendarLive venue={venue} date={date} view={view} revision={revision} />}
    </main>
  );
}
