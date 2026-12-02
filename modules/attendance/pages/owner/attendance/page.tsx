import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { CaretLeft, CaretRight, Plus } from '@phosphor-icons/react/dist/ssr';
import { getLocale, getTranslations } from 'next-intl/server';
import { attention, type Attention } from '@/modules/attendance/components/attention';
import { AddEntryForm, EntryEditor } from '@/modules/attendance/components/correction-form';
import { EntryAudit } from '@/modules/attendance/components/entry-audit';
import { LocationSelect } from '@/modules/attendance/components/location-select';
import { DayDate } from '@/modules/attendance/components/day-date';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { Panel } from '@/components/kit/panel';
import { LoadError } from '@/components/kit/load-error';
import { buttonClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { getRequestTimeZone } from '@/lib/tenant/context';
import { accountingWindow, workedSoFar } from '@/modules/attendance/server/period-window';
import { getDailyAttendance, getPeriodAttendance } from '@/modules/attendance/server/report';
import type { DayRow } from '@/modules/attendance/server/types';
import { listSchedulingRoster } from '@/lib/people/roster';
import { listLocations } from '@/lib/people/locations';
import { listPeriods } from '@/modules/scheduling/server/attendance-read';
import { pageRead } from '@/lib/http/page-read';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { dayFormat, formatDateRange, timeFormat } from '@/lib/i18n/dates';
import { addDays } from '@/lib/dates';

export async function generateMetadata() {
  const t = await getTranslations('OwnerAttendance');
  return { title: t('pageTitle') };
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** A repeated search parameter is a malformed URL, not a second filter. */
function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

const rowKey = (row: DayRow) => `${row.employeeId}.${row.locationId}`;

const linkClass = 'inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/**
 * Attendance, one day at a time. Rows are read-only —
 * name, rostered time, one status word and the reason it needs a look — and a
 * row opens one panel where its entries are corrected, voided or, for a missed
 * clock-in, added. "Needs attention" is computed from the rows (D6); nothing
 * is stored to say a row was approved. The date, location, filter and open
 * panel all live in the URL, so the page is a server render and a row can be
 * linked to. The period totals sit underneath, with their CSV.
 */
export default async function OwnerAttendancePage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const t = await getTranslations('OwnerAttendance');
  const locale = await getLocale();
  const request = await pageRequest();
  const params = await searchParams;
  const locationId = one(params.locationId);

  // "Today" is the tenant's today: the server's own date would show yesterday
  // through the first hours of a Tallinn morning. The zone is read only to
  // pick that default — once the URL names a date, the report's own answer
  // carries the zone every time on the page is formatted in.
  const requested = one(params.date)?.match(isoDate)?.[0];
  // The request's own cached tenant row, not a read of its own
  // before the others: the zone is no secret, and every read checks access.
  const zone = requested ? null : await getRequestTimeZone();
  const date = requested ?? localParts(new Date(), zone ?? 'UTC').date;

  const [daySettled, locationsSettled, employeesSettled, periodsSettled] = await Promise.allSettled([
    getDailyAttendance(request, { date, ...(locationId ? { locationId } : {}) }),
    listLocations(request),
    listSchedulingRoster(request),
    listPeriods(request),
  ]);
  // `attendance_disabled` reaches `pageRead` as an unknown code and answers
  // 404: a tenant without the module has no such page, which is also why the
  // nav carries no link to it.
  const dayRead = pageRead(daySettled, {});
  const locationsRead = pageRead(locationsSettled);
  const employeesRead = pageRead(employeesSettled);
  if ('denied' in dayRead || 'denied' in locationsRead || 'denied' in employeesRead) return <AccessDenied />;

  const day = 'ok' in dayRead ? dayRead.ok : null;
  const locations = 'ok' in locationsRead ? locationsRead.ok.locations : null;
  const employees = 'ok' in employeesRead ? employeesRead.ok.employees : null;
  const timeZone = day?.timeZone ?? zone ?? 'UTC';
  const manyLocations = (locations?.length ?? 0) > 1;

  // The totals span the accounting period the hours rules are judged over
  // (§3.4): the one around the day in view, for the locations in view. Without
  // the periods it still covers the accounting weeks, ending on that day.
  const periods = periodsSettled.status === 'fulfilled' && 'periods' in periodsSettled.value ? periodsSettled.value.periods : [];
  const inView = (locations ?? []).filter((candidate) => !locationId || candidate.id === locationId);
  const periodRange = accountingWindow(date, inView, periods);
  const scope: Record<string, string> = locationId ? { locationId } : {};
  const [periodSettled] = await Promise.allSettled([getPeriodAttendance(request, { ...periodRange, ...scope })]);
  const periodRead = pageRead(periodSettled, { optionalModule: true, moduleId: 'attendance' });
  if ('denied' in periodRead) return <AccessDenied />;
  const period = 'ok' in periodRead ? periodRead.ok : null;

  // Every time on this page is formatted in the tenant's zone on the server:
  // the viewer's own clock setting must not relabel a working-time record.
  const time = timeFormat(locale, timeZone);
  const clock = (at: Date) => time.format(at);
  const dayLabel = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  const rangeLabel = (from: string, to: string) => formatDateRange(locale, from, to);
  /** `YYYY-MM-DDTHH:mm` in the tenant's zone, the form the correction inputs take. */
  const wall = (at: Date) => {
    const local = localParts(at, timeZone);
    const hours = String(Math.floor(local.minutes / 60)).padStart(2, '0');
    return `${local.date}T${hours}:${String(local.minutes % 60).padStart(2, '0')}`;
  };
  /** "7 h 52 min", never raw minutes. */
  const duration = (minutes: number) => {
    const h = Math.floor(Math.abs(minutes) / 60);
    const m = Math.abs(minutes) % 60;
    const parts = [...(h ? [t('hours', { h })] : []), ...(m || !h ? [t('minutes', { m })] : [])];
    return `${minutes < 0 ? '−' : ''}${parts.join(' ')}`;
  };
  const reason = (why: Attention) => {
    switch (why.reason) {
      case 'stillOpen': return t('reason_stillOpen', { time: clock(why.end) });
      case 'late': case 'leftEarly': case 'over': case 'openLong': return t(`reason_${why.reason}`, { duration: duration(why.minutes) });
      default: return t(`reason_${why.reason}`);
    }
  };

  const now = new Date();
  const rows = (day?.rows ?? []).map((row) => ({ row, why: attention(row, now) }));
  const totals = period ? workedSoFar(period.employees, now) : [];
  const flagged = rows.filter((item) => item.why);
  // Needs attention is the default whenever there is anything in it; with
  // nothing to look at, the toggle is absent and every row shows (P4).
  const showAll = flagged.length === 0 || one(params.filter) === 'all';
  const shown = showAll ? rows : flagged;
  // "All" mixes flagged rows in with everything else; this is how a reviewer
  // hops between them without switching tabs. In "Needs attention" the shown
  // list already is the flagged rows in order, so "Save and next" alone does
  // the same job and this link would only repeat it.
  const openRow = one(params.row);
  const openFlaggedIndex = openRow ? flagged.findIndex((item) => rowKey(item.row) === openRow) : -1;
  const nextFlaggedRow = flagged[openFlaggedIndex + 1] ?? flagged[0];

  const href = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams();
    const base = { date, locationId: locationId ?? null, filter: one(params.filter) ?? null };
    for (const [key, value] of Object.entries({ ...base, ...changes })) if (value) next.set(key, value);
    return `/owner/attendance?${next}`;
  };
  const csv = (from: string, to: string) => `/api/owner/attendance/export.csv?${new URLSearchParams({ from, to, ...scope })}`;
  const monthStart = `${date.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(monthStart, -1);

  return (
    <main className="relative flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="text-3xl font-medium text-balance sm:pr-56">{t('title')}</h1>
      </div>
      {employees && locations && locations.length > 0 && (
        <div className="sticky bottom-0 z-10 -mx-4 order-last mt-6 flex justify-end bg-zinc-50 px-4 py-2 sm:absolute sm:top-0 sm:right-0 sm:bottom-auto sm:mx-0 sm:mt-0 sm:bg-transparent sm:p-0 dark:bg-zinc-950 sm:dark:bg-transparent">
          <Panel title={t('addTitle')} trigger={<><Plus size={18} {...icon} />{t('addEntry')}</>} triggerClassName={`${buttonClass} !w-auto inline-flex items-center gap-2`} param="add" settleBeforeClose>
            <AddEntryForm
              employees={employees.map(({ id, name }) => ({ id, name }))}
              locations={locations}
              timeZone={timeZone}
              date={date}
            />
          </Panel>
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
        <nav aria-label={t('dayNav')} className="flex items-center gap-1">
          <Link href={href({ date: addDays(date, -1), row: null })} title={t('previousDay')} className={linkClass}>
            <CaretLeft size={20} {...icon} /><span className="sr-only">{t('previousDay')}</span>
          </Link>
          <DayDate date={date} label={t('jumpDate')} valueLabel={dayLabel} go={t('go')} locationId={locationId} filter={one(params.filter)} />
          <Link href={href({ date: addDays(date, 1), row: null })} title={t('nextDay')} className={linkClass}>
            <CaretRight size={20} {...icon} /><span className="sr-only">{t('nextDay')}</span>
          </Link>
        </nav>
        {manyLocations && locations && (
          <div className="w-56">
            <LocationSelect label={t('location')} all={t('allLocations')} locations={locations} value={locationId ?? ''} />
          </div>
        )}
        {flagged.length > 0 && (
          <p className="flex gap-4 text-sm">
            <Link href={href({ filter: null })} aria-current={showAll ? undefined : 'page'}
              className={`inline-flex min-h-11 items-center rounded-md underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent ${showAll ? 'text-zinc-600 dark:text-zinc-400' : 'font-medium underline decoration-accent decoration-2'}`}>
              {t('needsAttention', { count: flagged.length })}
            </Link>
            <Link href={href({ filter: 'all' })} aria-current={showAll ? 'page' : undefined}
              className={`inline-flex min-h-11 items-center rounded-md underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent ${showAll ? 'font-medium underline decoration-accent decoration-2' : 'text-zinc-600 dark:text-zinc-400'}`}>
              {t('all', { count: rows.length })}
            </Link>
            {showAll && nextFlaggedRow && (
              <Link href={href({ row: rowKey(nextFlaggedRow.row) })} scroll={false}
                className="inline-flex min-h-11 touch-manipulation items-center rounded-md underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
                {t('nextFlagged')}
              </Link>
            )}
          </p>
        )}
      </div>

      <section aria-label={dayLabel} className="mt-6">
        {!day
          ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/attendance" />
          : shown.length === 0
            ? <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('empty')}</p>
            : (
              <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
                {shown.map(({ row, why }) => {
                  const key = rowKey(row);
                  const counted = row.entries.filter((entry) => entry.status !== 'voided');
                  const rostered = row.shifts.map((item) => `${clock(item.start)}–${clock(item.end)}`).join(', ');
                  const recorded = counted.map((entry) =>
                    `${clock(entry.clockedInAt)}–${entry.clockedOutAt ? clock(entry.clockedOutAt) : t('stillOpen')}`).join(', ');
                  const byEmployee = row.entries.some((entry) => entry.employeeAdded) ? 'employeeAdded'
                    : row.entries.some((entry) => entry.employeeEdited) ? 'employeeEdited' : null;
                  return (
                    <li key={key}>
                      <Link href={href({ row: key })} scroll={false}
                        className="flex min-h-14 touch-manipulation items-center gap-4 py-3 outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-accent hover:bg-zinc-100 dark:hover:bg-zinc-900">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium [overflow-wrap:anywhere]">{row.employeeName}</p>
                          {(rostered || recorded || (manyLocations && !locationId)) && <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">
                            <span className="tabular-nums">{rostered || recorded}</span>
                            {manyLocations && !locationId ? `${rostered || recorded ? ' · ' : ''}${row.locationName}` : ''}
                          </p>}
                        </div>
                        <p className="text-right text-sm">
                          <span className="sr-only">{t('statusLabel')}: </span>
                          <span className="inline-flex rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">{why && why.reason !== 'unscheduled' ? reason(why) : t(`status_${row.status}`)}</span>
                          {byEmployee ? <span className="block text-zinc-600 dark:text-zinc-400">{t(byEmployee)}</span> : !why && row.corrected && <span className="block text-zinc-600 dark:text-zinc-400">{t('corrected')}</span>}
                        </p>
                        <CaretRight size={16} {...icon} className="shrink-0 text-zinc-500" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
      </section>

      {/* Keep editors mounted when a correction removes their row from Needs
          attention; the panel must resolve unsaved siblings before closing. */}
      {rows.map(({ row }) => {
        const key = rowKey(row);
        const next = shown[shown.findIndex((item) => rowKey(item.row) === key) + 1];
        const nextHref = next ? href({ row: rowKey(next.row) }) : null;
        const counted = row.entries.filter((entry) => entry.status !== 'voided');
        const rostered = row.shifts.map((item) => `${clock(item.start)}–${clock(item.end)}`).join(', ');
        const recorded = counted.map((entry) =>
          `${clock(entry.clockedInAt)}–${entry.clockedOutAt ? clock(entry.clockedOutAt) : t('stillOpen')}`).join(', ');
        return (
          <Panel key={key} title={`${row.employeeName} · ${dayLabel}`} param="row" paramValue={key} settleBeforeClose>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-zinc-600 dark:text-zinc-400">{t('rostered')}</dt>
              <dd className="tabular-nums">{rostered || t('noSchedule')}</dd>
              <dt className="text-zinc-600 dark:text-zinc-400">{t('recorded')}</dt>
              <dd className="tabular-nums">{recorded || t('none')}</dd>
              {row.actualMinutes > 0 && (
                <>
                  <dt className="text-zinc-600 dark:text-zinc-400">{t('worked')}</dt>
                  <dd>{duration(row.actualMinutes)}</dd>
                </>
              )}
            </dl>
            {row.entries.map((entry) => (
              <div key={entry.id} className="mt-6 border-t border-zinc-300 pt-6 dark:border-zinc-700">
                {entry.status === 'voided'
                  ? <p className="text-sm">{clock(entry.clockedInAt)}–{entry.clockedOutAt ? clock(entry.clockedOutAt) : t('stillOpen')} · {t('voided')}</p>
                  : (
                    <EntryEditor
                      entryId={entry.id}
                      clockedIn={wall(entry.clockedInAt)}
                      clockedOut={entry.clockedOutAt ? wall(entry.clockedOutAt) : null}
                      timeZone={timeZone}
                      voidable={entry.status === 'closed'}
                      nextHref={nextHref}
                    />
                  )}
                {(entry.employeeAdded || entry.employeeEdited) && <p className="text-sm">{t(entry.employeeAdded ? 'employeeAdded' : 'employeeEdited')}</p>}
                {entry.corrected && <EntryAudit entryId={entry.id} timeZone={timeZone} />}
              </div>
            ))}
            {counted.length === 0 && employees && locations && (
              <div className="mt-6 border-t border-zinc-300 pt-6 dark:border-zinc-700">
                <AddEntryForm
                  employees={employees.map(({ id, name }) => ({ id, name }))}
                  locations={locations}
                  timeZone={timeZone}
                  date={date}
                  preset={{
                    employeeId: row.employeeId,
                    locationId: row.locationId,
                    start: row.shifts[0] ? wall(row.shifts[0].start) : `${date}T09:00`,
                    end: row.shifts.at(-1) ? wall(row.shifts.at(-1)!.end) : `${date}T17:00`,
                  }}
                />
              </div>
            )}
          </Panel>
        );
      })}

      {!('unavailable' in periodRead) && <section aria-labelledby="attendance-totals" className="mt-12">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="attendance-totals" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">
            {t('totalsTitle', { range: rangeLabel(periodRange.from, periodRange.to) })}
          </h2>
          <div className="flex items-center gap-4">
            {/* The period page is the only place for a custom-range CSV — these three presets aren't. */}
            <Link href={`/owner/attendance/period${locationId ? `?locationId=${locationId}` : ''}`}
              className="inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
              {t('periodLink')}
            </Link>
            <Link href={`/owner/attendance/tips${locationId ? `?locationId=${locationId}` : ''}`}
              className="inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
              {t('tipsLink')}
            </Link>
            <Link href="/owner/attendance/alerts"
              className="inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
              {t('alertsLink')}
            </Link>
            <Menu
              label={t('downloadCsv')}
              trigger={t('csv')}
              triggerClassName={secondaryButtonClass}
              items={[
                { label: t('csvPeriod'), href: csv(periodRange.from, periodRange.to), download: true },
                { label: t('csvThisMonth'), href: csv(monthStart, date), download: true },
                { label: t('csvLastMonth'), href: csv(`${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd), download: true },
              ]}
            />
          </div>
        </div>
        {!period
          ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/attendance" />
          : totals.length === 0
            ? <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('periodEmpty')}</p>
            : (
              <ul className="mt-2 divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
                {totals.map((row) => (
                  <li key={row.employeeId} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
                    <span className="[overflow-wrap:anywhere]">{row.employeeName}</span>
                    <span className="whitespace-nowrap tabular-nums">
                      {row.scheduledMinutes > 0
                        ? t('totalOf', { actual: duration(row.actualMinutes), scheduled: duration(row.scheduledMinutes) })
                        : duration(row.actualMinutes)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
      </section>}
    </main>
  );
}
