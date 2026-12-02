import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { CheckCircle, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { SuccessLine } from '@/components/onboarding/first-run';
import { Hint } from '@/components/onboarding/hint';
import { LoadError } from '@/components/kit/load-error';
import { PeriodActions } from '@/modules/scheduling/components/owner/period-actions';
import { ScheduleGrid } from '@/modules/scheduling/components/schedule/schedule-grid';
import { hasFailedCalendarSync } from '@/modules/scheduling/server/calendar/failed';
import { getCompliance } from '@/modules/scheduling/server/compliance';
import { getLabourCost } from '@/modules/scheduling/server/payroll/labour-cost';
import { formatDateRange } from '@/lib/i18n/dates';
import { isFirstPublish, managerOnboarding } from '@/lib/onboarding/facts';
import { pickHint } from '@/lib/onboarding/hint';
import { listSchedulingRoster } from '@/lib/people/roster';
import { getScheduleGrid, type ScheduleGridView } from '@/modules/scheduling/server/grid';
import { listLocations } from '@/lib/people/locations';
import { getPeriod } from '@/modules/scheduling/server/periods';
import { pageRead } from '@/lib/http/page-read';
import { uuidPattern } from '@/lib/people/input';
import { getReviewDiff } from '@/modules/scheduling/server/review';
import { listRoles } from '@/lib/people/roles';
import { scheduleHref, scheduleView } from '@/modules/scheduling/server/schedule-view';
import { getCoverageCalendar } from '@/modules/scheduling/server/coverage-calendar';
import { listStaffingTargets } from '@/modules/scheduling/server/staffing';

type PeriodRead = Awaited<ReturnType<typeof getPeriod>>;
type LocationRead = Awaited<ReturnType<typeof listLocations>>;

/**
 * What names the period: its location and its dates in the reader's locale.
 * A failed location read costs only the name, a failed period read everything,
 * so the heading never claims more than was read.
 */
async function identity(periodRead: PeriodRead | null, locationRead: LocationRead | null) {
  if (!periodRead || !('period' in periodRead)) return { named: 'none', location: '', dates: '' };
  const { period } = periodRead;
  const dates = formatDateRange(await getLocale(), period.startDate, period.endDate);
  const location = locationRead && 'locations' in locationRead
    ? locationRead.locations.find((l) => l.id === period.locationId)
    : undefined;
  return location ? { named: 'full', location: location.name, dates } : { named: 'dates', location: '', dates };
}

/** The first opening still ahead: one that has already ended can no longer be filled. */
function firstOpenAhead(grid: ScheduleGridView) {
  const open = grid.weeks.flatMap((week) => week.days.flatMap((day) => day.shifts)).filter((shift) => shift.isOpen);
  const now = Date.now();
  return open.find((shift) => shift.endsAt > now) ?? open[0];
}

/**
 * The staffing-target windows with no shift on the day the grid shows, read as
 * the Overview reads them, so its "plan missing shifts" lands on them. Null
 * when unread: the grid still renders without them.
 */
async function dayGaps(
  request: Parameters<typeof getCoverageCalendar>[0],
  period: { id: string; startDate: string; endDate: string },
  grid: ScheduleGridView,
  query: { view?: string; date?: string; shift?: string },
) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: grid.timeZone }).format(new Date());
  const day = scheduleView(grid, period, query, today).date;
  const read = await getCoverageCalendar(request, { from: day, to: day }).catch(() => null);
  return read && 'calendar' in read ? read.calendar.shortfalls.filter((gap) => gap.periodId === period.id) : null;
}

export async function generateMetadata({ params }: { params: Promise<{ periodId: string }> }) {
  const { periodId } = await params;
  // A malformed id 404s in the page; failing here first keeps this title off that response.
  if (!uuidPattern.test(periodId)) notFound();
  const t = await getTranslations('OwnerPeriods');
  const request = await pageRequest();
  const reads = await Promise.allSettled([getPeriod(request, periodId), listLocations(request)]);
  const value = <T,>(read: PromiseSettledResult<T>) => (read.status === 'fulfilled' ? read.value : null);
  return { title: t('detailPageTitle', await identity(value(reads[0]), value(reads[1]))) };
}

export default async function OwnerPeriodPage({
  params,
  searchParams,
}: {
  params: Promise<{ periodId: string }>;
  searchParams?: Promise<{ shift?: string | string[]; view?: string | string[]; date?: string | string[] }>;
}) {
  const t = await getTranslations('OwnerPeriods');
  const schedule = await getTranslations('ScheduleGrid');
  const builder = await getTranslations('ScheduleBuilder');
  const m = await getTranslations('M18Schedule');
  const compliance = await getTranslations('Compliance');
  const cost = await getTranslations('LabourCost');
  const { periodId } = await params;
  // `?shift=<id>` opens that shift's panel on load (Today's "Fill →" links here).
  const paramsQuery = await searchParams;
  const single = (value: string | string[] | undefined) => typeof value === 'string' ? value : undefined;
  const query = { shift: single(paramsQuery?.shift), view: single(paramsQuery?.view), date: single(paramsQuery?.date) };
  const request = await pageRequest();
  // The two onboarding facts ride along with the reads instead of after them;
  // neither throws, so the batch settles exactly as before.
  const [settled, onboarding, firstPublish] = await Promise.all([
    Promise.allSettled([
      getPeriod(request, periodId),
      getScheduleGrid(request, periodId),
      listSchedulingRoster(request),
      getReviewDiff(request, periodId),
      listLocations(request),
      listRoles(request),
      hasFailedCalendarSync(request, periodId),
      getCompliance(request, periodId),
      getLabourCost(request, periodId),
    ]),
    managerOnboarding(request),
    isFirstPublish(request, periodId),
  ]);
  const onboard = await getTranslations('Onboarding');
  const [periodRead, gridRead] = [pageRead(settled[0], { moduleId: 'scheduling' }), pageRead(settled[1], { moduleId: 'scheduling' })];
  if ('denied' in periodRead || 'denied' in gridRead) return <AccessDenied />;

  const period = 'ok' in periodRead ? periodRead.ok.period : null;
  const grid = 'ok' in gridRead ? gridRead.ok.grid : null;
  const gaps = period && grid ? await dayGaps(request, period, grid, query) : null;
  // A new shift's hours start from these; unread, the panel keeps 09:00–17:00.
  const staffing = period?.status === 'draft' ? await listStaffingTargets(request, period.locationId).catch(() => null) : null;
  const path = `/owner/periods/${encodeURIComponent(periodId)}`;
  const firstOpen = grid ? firstOpenAhead(grid) : undefined;
  const named = await identity(
    period && { period },
    settled[4].status === 'fulfilled' ? settled[4].value : null,
  );

  // A failed roster read disables assignment without hiding the schedule.
  const roster = settled[2].status === 'fulfilled' && 'employees' in settled[2].value
    ? settled[2].value.employees
    : null;
  // Likewise the roles: without them the panel simply offers no "+" (D3).
  const roles = settled[5].status === 'fulfilled' && 'roles' in settled[5].value
    ? settled[5].value.roles.map(({ id, name }) => ({ id, name }))
    : [];
  const edit = period?.status === 'draft'
    ? {
      periodId: period.id,
      locationId: period.locationId,
      employees: roster ?? [],
      roles,
      timeZone: grid?.timeZone,
      minDailyRestHours: grid?.minDailyRestHours,
      windows: staffing && 'staffing' in staffing ? staffing.staffing.targets : [],
    }
    : null;
  // Owner-only like the retry itself; a manager or a failed read offers no retry.
  const calendarFailed = settled[6].status === 'fulfilled' && 'failed' in settled[6].value && settled[6].value.failed;

  // What publishing would change, for the confirmation. Read here rather than
  // behind a fetch so the counts are on screen the moment the confirmation
  // opens; null means the read failed and the confirmation says so.
  const review = settled[3].status === 'fulfilled' && 'review' in settled[3].value
    ? settled[3].value.review
    : null;

  // The verdict against the Employment Contracts Act; a failed read shows no line rather than a guess.
  const verdict = settled[7].status === 'fulfilled' && 'compliance' in settled[7].value ? settled[7].value.compliance.report.verdict : null;

  // The estimated labour cost, owner-only: a manager's read is refused and shows no line.
  const labour = settled[8].status === 'fulfilled' && 'cost' in settled[8].value && settled[8].value.cost.rows.length > 0
    ? settled[8].value.cost
    : null;
  const euros = new Intl.NumberFormat(await getLocale(), { style: 'currency', currency: 'EUR' });

  // Only a location manager's first run: an owner gets no onboarding facts.
  const periodHint = onboarding && period && pickHint('period', { ...onboarding, periodStatus: period.status });

  return (
    <main data-schedule-view>
      {!period
        ? (
          <>
            <h1 className="text-3xl font-medium text-balance">{t('detailTitle', named)}</h1>
            <LoadError message={t('loadError')} reload={t('reload')} path={path} />
          </>
        )
        : (
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
            <div className="min-w-0">
              <h1 className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-2xl font-medium sm:text-3xl"><span className="hidden lg:inline">{builder('schedule')}</span><span className="lg:text-base lg:font-normal lg:tracking-normal">{t('detailTitle', { ...named, dates: named.dates.replace(/\s/g, '\u00a0') })}</span></h1>
              {/* One status line: the word, the version, and counts only when
                  they are not zero (P4). A separator leads its item and wraps
                  with it, so no line ends in "·". */}
              <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-700 dark:text-zinc-300">
                <span>{t(`status_${period.status}`)}</span>
                {period.version > 1 && (
                  <span className="whitespace-nowrap"><span aria-hidden>·&nbsp;</span><span className="tabular-nums">{t('version', { version: period.version })}</span></span>
                )}
                {grid && grid.totals.shifts > 0 && (
                  <span className="tabular-nums"><span aria-hidden>·&nbsp;</span>{m('periodShifts', { count: grid.totals.shifts })}</span>
                )}
              </p>
              {/* The unfilled count is an action on its own line, above the
                  grid, and jumps to the first open cell (§3.1 step 3). */}
              {grid && grid.totals.open > 0 && (
                <p className="mt-1 text-sm">
                  <a
                    href={firstOpen ? scheduleHref(path, 'week', firstOpen.date, firstOpen.id) : '#first-open'}
                    className="inline-flex min-h-11 touch-manipulation items-center gap-1 rounded-md font-medium text-amber-900 underline decoration-amber-600 underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-8 dark:text-amber-200"
                  >
                    <WarningCircle size={16} {...icon} className="shrink-0" />
                    {schedule('openCount', { count: grid.totals.open })}
                  </a>
                </p>
              )}
              {verdict && (
                <p className="mt-1 text-sm text-zinc-700 dark:text-zinc-300">
                  {grid?.totals.shifts === 0
                    ? <Link href={`${path}/compliance`} className="inline-flex min-h-11 items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-0">{compliance('periodUnchecked')}</Link>
                    : verdict.kind === 'compliant'
                    ? <Link href={`${path}/compliance`} className="inline-flex min-h-11 items-center gap-1 rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-0"><CheckCircle size={16} {...icon} className="shrink-0" />{compliance('periodCompliant')}</Link>
                    : (
                      <Link href={`${path}/compliance`} className="inline-flex min-h-11 touch-manipulation items-center gap-1 rounded-md font-medium text-amber-900 underline decoration-amber-600 underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-8 dark:text-amber-200">
                        <WarningCircle size={16} {...icon} className="shrink-0" />
                        {compliance('periodIssues', { count: verdict.count })}
                      </Link>
                    )}
                </p>
              )}
              {labour && (
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-zinc-700 dark:text-zinc-300">
                  <Link href={`${path}/compliance#labour-cost`} className="inline-flex min-h-11 touch-manipulation items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-8">
                    {/* Nobody priced is an unknown cost, not a cost of zero. */}
                    {labour.unpriced === labour.rows.length
                      ? cost('periodLineUnknown')
                      : cost('periodLine', { amount: euros.format(labour.grossCents / 100) })}
                  </Link>
                  {labour.unpriced > 0 && (
                    <span className="text-amber-900 dark:text-amber-200"><span aria-hidden>·&nbsp;</span>{cost('periodUnpriced', { count: labour.unpriced })}</span>
                  )}
                </p>
              )}
              {period.status === 'draft' && period.previousVersionId && <Link href={`/owner/periods/${period.previousVersionId}`} className="inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{m('viewPublished')}</Link>}
              {firstPublish && review && <SuccessLine className="mt-2" text={onboard('firstPublish', { count: review.notified })} />}
              {periodHint && <Hint className="mt-3" text={onboard(periodHint, { nextVersion: m('makeChanges') })} />}
            </div>
            <PeriodActions
              calendarHref={`/owner/periods?${new URLSearchParams({ venue: period.locationId, date: query.date ?? period.startDate, view: query.view === 'week' ? 'week' : 'month' })}`}
              periodId={period.id}
              status={period.status}
              calendarFailed={calendarFailed}
            />
          </div>
        )}

      {grid && period
        ? <ScheduleGrid grid={grid} period={period} people={roster?.filter((person) => person.locationIds.includes(period.locationId)) ?? null} edit={edit} status={period.status} query={query} gaps={gaps} />
        : <LoadError message={schedule('loadError')} reload={schedule('reload')} path={path} />}
    </main>
  );
}
