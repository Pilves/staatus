import { and, asc, eq, inArray } from 'drizzle-orm';
import { moduleAvailable } from '@/lib/modules/availability';
import { withTenantContext } from '@/db/client';
import { DAY_MS } from '@/lib/dates';
import { taskSection } from '@/db/schema';
import type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
import { listLocations } from '@/lib/people/locations';
import { tenantTimeZone } from '@/modules/scheduling/server/attendance-read';
import { listPeriods, type PeriodSummary } from '@/modules/scheduling/server/periods';
import { listProjects } from '@/modules/tasks/server/projects';
import type { CallerFacts, PeriodFact, TaskProjectFact } from './prompt';

/**
 * What the system prompt says about the caller: their role, the locations
 * they hold (the same narrowed list `locations.list` would return), the
 * tenant's zone, today's date, weekday and weeks in it, the current and
 * next schedule periods of those locations, and the task projects they see
 * with their sections — with ids, so the common questions and a task draft
 * need no lookup round.
 */
export async function callerFacts(request: OwnerRequest, access: TenantStaffAccess, locale: 'en' | 'et'): Promise<CallerFacts> {
  const [listed, periods, timeZone, taskProjects] = await Promise.all([
    listLocations(request),
    listPeriods(request),
    withTenantContext(access.businessId, (tx) => tenantTimeZone(tx, access.businessId)),
    moduleAvailable('tasks') ? taskProjectFacts(request, access.businessId) : Promise.resolve([]),
  ]);
  const locations = 'locations' in listed ? listed.locations.map(({ id, name }) => ({ id, name })) : [];
  const calendar = calendarFacts(new Date(), timeZone);
  return {
    role: access.role,
    locations,
    timeZone,
    ...calendar,
    periods: 'periods' in periods ? periodFacts(periods.periods, locations, calendar.today) : [],
    taskProjects,
    locale,
  };
}

/**
 * The active task projects `listProjects` gives the caller — so the Tasks gate
 * and location scope are the module's own — with their sections in order. None
 * without Tasks access.
 */
async function taskProjectFacts(request: OwnerRequest, businessId: string): Promise<TaskProjectFact[]> {
  const listed = await listProjects(request);
  if ('error' in listed || listed.projects.length === 0) return [];
  const ids = listed.projects.map((project) => project.id);
  const sections = await withTenantContext(businessId, (tx) => tx
    .select({ projectId: taskSection.projectId, id: taskSection.id, name: taskSection.name })
    .from(taskSection)
    .where(and(eq(taskSection.businessId, businessId), inArray(taskSection.projectId, ids)))
    .orderBy(asc(taskSection.position), asc(taskSection.id)));
  return listed.projects.map((project) => ({
    id: project.id,
    name: project.name,
    location: project.locationName,
    sections: sections.filter((section) => section.projectId === project.id).map(({ id, name }) => ({ id, name })),
  }));
}

/**
 * Per location, the live periods (any status but superseded) that hold today
 * and those that start first after it. A draft next version beside its
 * published period is listed too; the status tells them apart.
 */
export function periodFacts(periods: PeriodSummary[], locations: { id: string; name: string }[], today: string): PeriodFact[] {
  const facts: PeriodFact[] = [];
  for (const location of locations) {
    const live = periods.filter((period) => period.locationId === location.id && period.status !== 'superseded');
    const fact = (period: PeriodSummary, when: PeriodFact['when']): PeriodFact =>
      ({ id: period.id, location: location.name, when, from: period.startDate, to: period.endDate, status: period.status });
    const ahead = live.filter((period) => period.startDate > today).sort((a, b) => a.startDate.localeCompare(b.startDate));
    facts.push(
      ...live.filter((period) => period.startDate <= today && today <= period.endDate).map((period) => fact(period, 'current')),
      ...ahead.filter((period) => period.startDate === ahead[0].startDate).map((period) => fact(period, 'next')),
    );
  }
  return facts;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Today, its weekday and the Monday–Sunday weeks around it, so the model
 * never has to work out what "Friday" or "next week" means. Only the day is
 * read in the tenant zone; the rest is calendar arithmetic on UTC midnights,
 * which no daylight-saving change can shift.
 */
export function calendarFacts(now: Date, timeZone: string): Pick<CallerFacts, 'today' | 'weekday' | 'thisWeek' | 'nextWeek'> {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const day = new Date(midnight).getUTCDay();
  const monday = midnight - ((day + 6) % 7) * DAY_MS;
  return {
    today,
    weekday: WEEKDAYS[day],
    thisWeek: { from: isoDay(monday), to: isoDay(monday + 6 * DAY_MS) },
    nextWeek: { from: isoDay(monday + 7 * DAY_MS), to: isoDay(monday + 13 * DAY_MS) },
  };
}
