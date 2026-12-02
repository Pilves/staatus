import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { ArrowLineDown, CalendarBlank, CalendarDots, CaretLeft, CaretRight, Check, GridFour, Minus, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { dayFormat, formatDateRange } from '@/lib/i18n/dates';
import styles from './overview.module.css';
import { dayRoleOpenings } from './coverage-day-view';
import { DayFillingPanel, FillOpening, PublishedPlan } from './fill-opening';
import { AskToCover } from '../cover/ask-to-cover';
import { icon } from '@/components/icon';
import type { CoverageCalendar as Calendar } from '@/modules/scheduling/server/coverage-calendar';
import {
  calendarGrid, calendarHref, coverageIndex, summarizeCoverage, coverageHeat, coverageRoles,
  type CalendarView, type VenueDayState, type CoverageHeat,
} from '@/modules/scheduling/server/coverage-view';

/**
 * The manager home's coverage calendar
 * (the project documentation §3.9, "Coverage calendar"): a month or
 * week heatmap of assigned/needed staffing positions.
 * Green is fully assigned; open positions stay neutral. Every state carries a word or a count beside it (the project documentation §4.3).
 *
 * All state is in the URL (`view`, `date`, `venues`), so it is a server
 * component with plain links; only the venue picker is a client leaf.
 */

const control = 'inline-flex min-h-11 sm:min-h-10 touch-manipulation items-center justify-center rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const primary = 'inline-flex min-h-11 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-[var(--on-accent)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const timeClass = 'font-mono text-sm tabular-nums whitespace-nowrap';

/** Green confirms coverage; neutral openings and pale unscheduled days keep the calendar quiet. */
const heatTone: Record<CoverageHeat, string> = {
  covered: 'bg-[#e8eee4] text-zinc-800 dark:bg-[#44523f] dark:text-zinc-100',
  low: 'bg-zinc-50 text-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
  medium: 'bg-zinc-50 text-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
  high: 'bg-zinc-50 text-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
  unknown: 'bg-zinc-100 text-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
  empty: 'bg-zinc-50 text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400',
};

// Past working days stay neutral; known days without shifts are subtly lighter.
const pastTone = 'bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400';
const pastEmptyTone = 'bg-zinc-50 text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400';

const tone: Record<VenueDayState, string> = {
  short: 'bg-zinc-50 text-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
  covered: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  empty: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400',
  none: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400',
};

const utc = (date: string) => new Date(`${date}T00:00:00Z`);

type Props = { calendar: Calendar; view: CalendarView; date: string; venues: string[] | null; home?: boolean };

function shownVenues(calendar: Calendar, venues: string[] | null) {
  return venues ? calendar.locations.filter((l) => venues.includes(l.id)) : calendar.locations;
}

export async function CoverageCalendar({ calendar, view, date, venues, home = false }: Props) {
  const t = await getTranslations('CoverageCalendar');
  const m = await getTranslations('M18Manager');
  const locale = await getLocale();
  const { today } = calendar;
  const grid = calendarGrid(view, date, today);
  const venueDay = coverageIndex(calendar);
  const shown = shownVenues(calendar, venues);
  const href = (query: { view?: CalendarView; date?: string; venues?: string[] | null }) =>
    calendarHref({ view, date, venues, home, ...query });
  const summary = summarizeCoverage(calendar, view, date, venues);

  const fullDate = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const rangeLabel = view === 'month'
    ? dayFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utc(date))
    : formatDateRange(locale, grid.from, grid.to);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  return (
    <section aria-labelledby="coverage-range" className={`${styles.calendar} min-w-0 flex flex-col gap-1`}>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
        <div className="order-first flex w-full items-center justify-between gap-1 sm:order-none sm:w-auto">
          <Link href={href({ date: grid.previous })} scroll={false} aria-label={t(view === 'month' ? 'previousMonth' : 'previousWeek')} title={t(view === 'month' ? 'previousMonth' : 'previousWeek')} className={`${control} size-11 sm:size-10 hover:bg-zinc-100 dark:hover:bg-zinc-900`}>
            <CaretLeft size={18} {...icon} />
          </Link>
          <h2 id="coverage-range" aria-live="polite" className="min-w-44 text-center text-lg font-medium">{rangeLabel}</h2>
          <Link href={href({ date: grid.next })} scroll={false} aria-label={t(view === 'month' ? 'nextMonth' : 'nextWeek')} title={t(view === 'month' ? 'nextMonth' : 'nextWeek')} className={`${control} size-11 sm:size-10 hover:bg-zinc-100 dark:hover:bg-zinc-900`}>
            <CaretRight size={18} {...icon} />
          </Link>
        </div>
        <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto">
          <div role="group" aria-label={t('viewLabel')} className="inline-flex overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
            {(['week', 'month'] as const).map((option) => (
              <Link key={option} href={href({ view: option })} scroll={false} aria-current={option === view ? 'true' : undefined}
                className={`${control} gap-1 rounded-none px-3 ${option === view ? 'bg-zinc-100 dark:bg-zinc-900' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}>
                {option === 'week' ? <CalendarDots size={18} {...icon} /> : <GridFour size={18} {...icon} />}<span>{t(option)}</span>
              </Link>
            ))}
          </div>
          <a href="#coverage-day" className={`${linkClass} gap-1 sm:hidden`}><ArrowLineDown size={18} {...icon} />{m('viewDay')}</a>
        </div>
      </div>

      <div className="flex flex-wrap gap-1 text-xs leading-5 text-zinc-700 dark:text-zinc-300" aria-live="polite">
        <span className="rounded-full bg-zinc-100 px-2 dark:bg-zinc-800">{summary.from === null ? t('pastPeriod') : summary.open > 0 ? t('openShiftsAhead', { count: summary.open })
          : summary.total === 0 ? t('noShiftsInRange') : t('allShiftsFilled', { count: summary.total })}</span>
        {summary.additionalNeeded > 0 && <span className="rounded-full bg-zinc-100 px-2 dark:bg-zinc-800"><span className="sr-only">. </span>{t('additionalNeeded', { count: summary.additionalNeeded })}</span>}
        {summary.unscheduledDays > 0 && <span className="rounded-full bg-zinc-100 px-2 dark:bg-zinc-800"><span className="sr-only">. </span>{t('unscheduled', { count: summary.unscheduledDays })}</span>}
      </div>

      <div className={`${styles.calendarFrame} overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700`}>
        <div aria-hidden className="grid grid-cols-7 border-b border-zinc-300 bg-zinc-100 text-xs font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
          {grid.days.slice(0, 7).map((day) => <span key={day} className="px-1 py-1.5 text-center sm:px-2 sm:text-left">{weekday.format(utc(day))}</span>)}
        </div>
        <ol data-view={view} aria-label={t('calendarLabel', { range: rangeLabel })} className={`${styles.days} grid grid-cols-7`} style={{ gridTemplateRows: `repeat(${grid.days.length / 7}, minmax(0, 1fr))` }}>
          {grid.days.map((day) => {
            const entries = shown.map((l) => venueDay(l.id, day));
            const coverage = coverageHeat(entries);
            const roles = coverageRoles(entries).sort((a, b) => a.name.localeCompare(b.name, locale));
            const { assigned, needed, unknown, heat } = coverage;
            const past = day < today;
            const historyTone = heat === 'empty' ? pastEmptyTone : pastTone;
            const missing = needed - assigned;
            const state = missing > 0 ? 'short' : unknown > 0 ? 'none' : needed > 0 ? 'covered' : 'empty';
            const Marker = state === 'short' ? WarningCircle : state === 'covered' ? Check : state === 'none' ? CalendarBlank : Minus;
            const status = needed > 0 ? t('positionsAssigned', { assigned, needed }) : t(unknown > 0 ? 'noSchedule' : 'noShifts');
            const incomplete = unknown > 0 && needed > 0 ? t('missingVenueSchedules', { count: unknown }) : '';
            const label = `${fullDate.format(utc(day))}. ${day === today ? t('today') + '. ' : ''}${day === date ? t('selectedDay') + '. ' : ''}${past ? t('pastDay') + '. ' : ''}${status}${incomplete ? '. ' + incomplete : ''}`;
            const cell = `${styles.day} min-w-0 border-b border-r border-zinc-300 dark:border-zinc-700 [&:nth-child(7n)]:border-r-0`;
            if (!grid.inView(day)) return <li key={day} aria-hidden className={`${cell} bg-zinc-50 p-2 font-mono text-xs text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400`}>{Number(day.slice(8))}</li>;
            return (
              <li key={day} className={cell}>
                <Link href={href({ date: day })} scroll={false} aria-current={day === today ? 'date' : undefined}
                  data-selected={day === date || undefined} data-today={day === today || undefined} data-past={past || undefined} data-coverage={heat}
                  aria-label={`${label}${roles.length ? '. ' + roles.map((role) => t('roleCoverage', role)).join('. ') : ''}`} title={[...roles.map((role) => `${role.assigned}/${role.needed} ${role.name}`), incomplete].filter(Boolean).join(' · ') || undefined}
                  className={`${styles.dayLink} flex h-full flex-col items-center gap-1 p-1 sm:items-stretch sm:p-2 focus-visible:relative focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${past ? historyTone : heatTone[heat]} ${day === date ? 'outline-2 -outline-offset-2 outline-accent' : 'hover:ring-1 hover:ring-inset hover:ring-zinc-300 dark:hover:ring-zinc-600'} ${day === today ? styles.today : ''}`}>
                  <span className="flex w-full items-center justify-between gap-1">
                    <span className={`${styles.date} inline-flex items-center gap-1.5 text-lg font-semibold leading-6 text-zinc-900 dark:text-zinc-100`}>
                      <span className={`${day === today ? styles.todayNumber + ' bg-accent text-[var(--on-accent)]' : 'px-1'} font-mono tabular-nums`}>{Number(day.slice(8))}</span>
                      {/* Cell text colour: the accent circle already marks today; accent-on-heat fails contrast. */}
                      {day === today && <span className="sr-only text-[10px] font-medium sm:not-sr-only">{t('today')}</span>}
                    </span>
                    {unknown > 0 && needed > 0 && <WarningCircle aria-label={t('incomplete')} size={13} {...icon} className="hidden shrink-0 sm:block" />}
                  </span>
                  {/* A day no period reaches stays blank on a phone; the label still says so. */}
                  {state !== 'none' && <span aria-hidden className={`inline-flex min-h-6 items-center justify-center gap-0.5 rounded px-0.5 font-mono text-xs tabular-nums sm:hidden ${past ? historyTone : tone[state]}`}>
                    <Marker size={14} {...icon} />
                    {state === 'short' ? missing : state === 'covered' ? assigned : null}
                  </span>}
                  <span aria-hidden className={`${styles.roleList} hidden min-h-0 flex-1 flex-col justify-start gap-0.5 sm:flex`} data-overflow={roles.length > 2 || undefined}>
                    {needed > 0 ? <>
                      {roles.slice(0, 2).map((role) => <span key={role.name} className={`${styles.roleRow} flex min-w-0 items-baseline gap-1.5 text-xs leading-4`} title={`${role.assigned}/${role.needed} ${role.name}`}>
                        <span className={`${styles.roleCount} shrink-0 font-mono font-medium tabular-nums`}>{role.assigned}/{role.needed}</span>
                        <span className="min-w-0 truncate">{role.name}</span>
                      </span>)}
                      {roles.length > 2 && <span className="text-[10px] leading-3">
                        <span className={styles.moreRoles}>{t('moreRoles', { count: roles.length - 2 })}</span>
                        <span className={styles.moreRolesCompact}>{t('moreRoles', { count: roles.length - 1 })}</span>
                      </span>}
                    </> : <span className="break-words text-[10px] leading-tight sm:text-xs">{t(unknown > 0 ? 'noSchedule' : 'noShifts')}</span>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      </div>

      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400 sm:hidden">
        <li className="inline-flex items-center gap-1"><WarningCircle size={14} {...icon} />{m('openShifts')}</li>
        <li className="inline-flex items-center gap-1"><Check size={14} {...icon} />{m('filledShifts')}</li>
        <li className="inline-flex items-center gap-1"><Minus size={14} {...icon} />{t('noShifts')}</li>
      </ul>
      <div className="hidden flex-wrap items-center justify-between gap-x-3 sm:flex gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
        <span>{t('ratioLegend')}</span>
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          <li className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-flex overflow-hidden rounded-sm"><span className={`h-2.5 w-2 ${pastTone}`} /><span className={`h-2.5 w-2 ${pastEmptyTone}`} /></span>{t('pastDays')}</li>
          <li className="inline-flex items-center gap-1.5"><span aria-hidden className={`h-2.5 w-3.5 rounded-sm ${heatTone.covered}`} />{t('heatCovered')}</li>
          <li className="inline-flex items-center gap-1.5"><span aria-hidden className={`h-2.5 w-3.5 rounded-sm border border-zinc-300 dark:border-zinc-700 ${heatTone.low}`} />{t('heatShort')}</li>
          <li className="inline-flex items-center gap-1.5"><span aria-hidden className={`h-2.5 w-3.5 rounded-sm ${heatTone.unknown}`} />{t('noSchedule')}</li>
        </ul>
      </div>
    </section>
  );
}

/** Target-only shortages need shifts planned before they can be assigned. */
async function PlanShifts({ periodId, status, date }: { periodId: string; status: 'published' | 'draft'; date: string }) {
  const t = await getTranslations('ManagerDay');
  return status === 'published'
    ? <PublishedPlan periodId={periodId} date={date} />
    : <Link href={`/owner/periods/${periodId}?date=${date}`} className={primary}><CalendarBlank size={18} {...icon} />{t('planShifts')}</Link>;
}

/** One day, ordered by need. General management work lives outside this panel. */
export async function CoverageDay({ calendar, date, venues }: Omit<Props, 'view'>) {
  const t = await getTranslations('CoverageCalendar');
  const m = await getTranslations('M18Manager');
  const d = await getTranslations('ManagerDay');
  const locale = await getLocale();
  const venueDay = coverageIndex(calendar);
  const shown = shownVenues(calendar, venues).map((l) => ({ ...l, day: venueDay(l.id, date) }))
    .sort((a, b) => b.day.missing - a.day.missing || a.name.localeCompare(b.name));
  const missing = shown.reduce((sum, l) => sum + l.day.missing, 0);
  const unscheduled = shown.filter((l) => l.day.state === 'none').length;
  const past = date < calendar.today;
  const heading = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(utc(date));
  return (
    <section aria-labelledby="coverage-day">
      <DayFillingPanel heading={<>
        <div className="flex flex-wrap items-center gap-x-2">
          <h2 id="coverage-day" tabIndex={-1} className="scroll-mt-4 text-lg font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{heading}</h2>
          {date === calendar.today && <span className="rounded bg-accent/10 px-1.5 py-0.5 text-xs font-medium text-zinc-700 dark:text-zinc-200">{t('today')}</span>}
        </div>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          {missing > 0 ? d(past ? 'pastMissing' : 'positionsToFill', { count: missing })
            : unscheduled === shown.length ? t('dayNothing') : unscheduled > 0 ? m('dayUnscheduled', { count: unscheduled })
              : shown.every((l) => l.day.state === 'empty') ? t('noShifts') : d(past ? 'pastCovered' : 'fullyStaffed')}
        </p>
      </>}>
        {shown.map(({ id, name, day }) => {
          const openings = dayRoleOpenings(day.shifts, day.shortfalls);
          const assigned = day.shifts.filter((shift) => shift.employeeName !== null)
            .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.roleName.localeCompare(b.roleName));
          const rows = [...day.shifts, ...day.shortfalls];
          const periods = [...new Set(rows.map((shift) => shift.periodId))];
          return (
            <div key={id} className="mt-5 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <h3 className="text-sm font-medium [overflow-wrap:anywhere]">{name}</h3>
              {day.state !== 'none' && <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{d(day.draft ? 'draftStatus' : 'publishedStatus')}</p>}
              {day.state === 'none' ? <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                {t('dayNothing')} {!past && <Link href="/owner/periods" className={linkClass}>{t('openSchedule')}</Link>}
              </p> : <>
                {day.state === 'empty' && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('noShifts')}</p>}
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {openings.map((role) => <li key={role.roleName} className="py-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <h4 className="min-w-0 text-base font-medium [overflow-wrap:anywhere]">{role.roleName}</h4>
                      <span role="img" aria-label={d('filledOf', { filled: role.filled, total: role.needed })} className="shrink-0 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 tabular-nums dark:bg-red-950 dark:text-red-300"><span aria-hidden="true">{role.filled} / {role.needed}</span></span>
                    </div>
                    {role.windows.map((group) => <div key={group.key}>
                      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                        <span className={timeClass}>{group.startTime}–{group.endTime}</span>
                        {group.endsNextDay && <span> {d('nextDay')}</span>}
                      </p>
                      {!past && group.reassign > 0 && <p className="mt-1 text-xs font-medium text-zinc-800 dark:text-zinc-200">{d('needsReassigning', { count: group.reassign })}</p>}
                      {!past && group.openShiftIds.length > 0 && <>
                        <FillOpening periodId={group.periodId} shiftId={group.openShiftIds[0]} slot={group.slot} status={group.status} />
                        {/* Asking fills nothing: the counts above stay until a confirmation (ADR 0068).
                            Only a shift with a published shift behind it can be asked about. */}
                        {group.coverShiftId && <AskToCover key={group.coverShiftId} periodId={group.periodId} shiftId={group.coverShiftId} />}
                      </>}
                    </div>)}
                  </li>)}
                </ul>
                {!past && periods.length > 0 && <div className="mt-3">
                  {periods.length === 1
                    ? <PlanShifts periodId={periods[0]} status={rows[0].status} date={date} />
                    : <Link href={`/owner/periods?venue=${encodeURIComponent(id)}&date=${encodeURIComponent(date)}`} className={primary}><CalendarBlank size={18} {...icon} />{d('planShifts')}</Link>}
                </div>}
                {assigned.length > 0 && <details className="mt-2">
                  <summary className={`${linkClass} cursor-pointer`}>{d('assignedTeam', { count: assigned.length })}</summary>
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {assigned.map((shift) => <li key={shift.id} className="py-2 text-sm">
                      <p className="font-medium [overflow-wrap:anywhere]">{shift.employeeName}</p>
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">{shift.roleName} · <span className="font-mono">{shift.startTime}–{shift.endTime}</span>{shift.endsNextDay && ` ${d('nextDay')}`}</p>
                    </li>)}
                  </ul>
                </details>}
                {periods.map((periodId) => <Link key={periodId} href={`/owner/periods/${periodId}?date=${date}`} className={linkClass}>{d(day.draft && !past ? 'reviewPublish' : 'viewSchedule')}</Link>)}
              </>}
            </div>
          );
        })}
      </DayFillingPanel>
    </section>
  );
}
