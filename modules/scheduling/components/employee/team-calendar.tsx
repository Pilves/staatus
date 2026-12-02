import rowMotion from './employee-actions.module.css';
import Link from 'next/link';
import { ContinuousTeamCalendar } from './continuous-team-calendar';
import { TimelineAvailability } from './timeline-availability';
import { ShiftDetails } from './shift-details';
import type { PendingOffer } from './offer-mark';
import type { MyAvailabilityEntry } from '@/modules/scheduling/server/employee-availability';
import type { listTeamCalendar } from '@/modules/scheduling/server/team-calendar';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { ArrowsInSimple, CalendarBlank, CaretDown, CaretLeft, CaretRight, Columns, GridFour, User, Users, X } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { personStripe } from '@/lib/people/person-color';
import { TeamCalendarScroller } from '@/modules/scheduling/components/employee/team-calendar-scroller';
import { TeamCalendarMonth } from '@/modules/scheduling/components/employee/team-calendar-month';
import { CloseOnEscape } from '@/modules/scheduling/components/employee/close-on-escape';
import { KeepMonth } from '@/modules/scheduling/components/employee/keep-month';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import type { CalendarDisplay } from '@/lib/owner/calendar-display';
import { initialsFor, type TeamGroup } from '@/modules/scheduling/server/team-calendar-view';
import { shiftHours } from '@/modules/scheduling/rules/interval';
import motion from './team-calendar-motion.module.css';

// Only the initials stay pinned; once the names have scrolled under them
// (`data-scrolled`, set by the scroller) they draw an edge. A shadow, not a
// border, so the column does not change width.
const sticky = 'sticky left-0 z-[1] bg-zinc-50 dark:bg-zinc-950 [[data-scrolled]_&]:shadow-[inset_-1px_0_var(--color-zinc-300)] dark:[[data-scrolled]_&]:shadow-[inset_-1px_0_var(--color-zinc-700)]';
const MENU = 'team-calendar-menu';
const COMPACT_COOKIE = 'team_calendar_compact';
const LAYOUT_COOKIE = 'team_calendar_layout';

/** Compact mode is per device, like the theme: a cookie, no user column. */
export async function readCompact() {
  return (await cookies()).get(COMPACT_COOKIE)?.value === 'on';
}

export async function setCompact(formData: FormData) {
  'use server';
  const store = await cookies();
  if (formData.get('compact') === 'on') store.set(COMPACT_COOKIE, 'on', { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' });
  else store.delete(COMPACT_COOKIE);
  revalidatePath('/employee/calendar');
}

/** Scrolling days or a whole month at once: per device, like compact mode. */
export async function readLayout() {
  return (await cookies()).get(LAYOUT_COOKIE)?.value === 'month' ? 'month' as const : 'strip' as const;
}

export async function setLayout(formData: FormData) {
  'use server';
  const store = await cookies();
  if (formData.get('layout') === 'month') store.set(LAYOUT_COOKIE, 'month', { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' });
  else store.delete(LAYOUT_COOKIE);
  // No redirect back to the address: Next renders the redirect target by an
  // internal fetch whose Host is the container's, not the tenant's, so the
  // page came back as Not found. The re-render keeps the address as it is.
  revalidatePath('/employee/calendar');
}

/**
 * The team's shifts as one compact grid: people down, days across, scrolled
 * sideways by thumb (§3.8 "Team calendar"). One row per person across roles,
 * alphabetically after the viewer, whose row uses the accent colour. The
 * position filter narrows the shifts in those rows. Each person is an initials
 * circle, extended where two people in view share initials, and each shift
 * keeps its role alongside its hours. The initials and month in view stay put
 * while the days scroll; the names scroll away
 * under the initials. The browser does the scrolling; the client code keeps
 * the scroll across a visit to the swap form, names the month in view and
 * lets Escape close the menus. Each of the employee's own shifts opens details;
 * eligible ones offer the swap form with the shift preselected. Personal
 * and Team are links (`?view=personal`), so the server renders either; so is
 * the position filter (`?position=`) inside the native calendar picker, which
 * needs no script. `compact` (a switch in the header, remembered per
 * device) shows each shift as one short line, "08–16", with no length, and
 * tightens the rows. A day someone is unavailable all day is a crossed-out
 * block, with no reason given. The month picker, a native disclosure,
 * opens any month as a whole (`?month=YYYY-MM`); its year arrows move to the
 * same month a year away and Today goes back to the four weeks from today.
 * `layout: 'month'` (the Grid button at the end of the picker's row,
 * remembered per device) draws the month as a wall calendar instead, which
 * needs no sideways scrolling.
 */
export async function TeamCalendar({ dates, today, month: picked, monthInAddress = true, groups, offerable, offers = {}, compact, layout = 'strip', display = 'times', holidays = [], shortenedDays = [], personal, position, positions, showLocation, timeZone, locale, data, entries = [], blockedDates = [] }: {
  dates: string[];
  today: string | null;
  month: string | null;
  /** False when `month` is the grid's default rather than `?month=`. */
  monthInAddress?: boolean;
  compact: boolean;
  layout?: 'strip' | 'month';
  /** Already `times` for a business with several locations. */
  display?: CalendarDisplay;
  /** Public holidays and §53 shortened days to name in the date headers. */
  holidays?: { date: string; key: string }[];
  shortenedDays?: string[];
  personal: boolean;
  position: string | null;
  positions: string[];
  offerable: Set<string>;
  offers?: Record<string, PendingOffer>;
  groups: TeamGroup[];
  showLocation: boolean;
  timeZone: string;
  locale: string;
  data?: Exclude<Awaited<ReturnType<typeof listTeamCalendar>>, { error: unknown }>;
  entries?: MyAvailabilityEntry[];
  blockedDates?: string[];
}) {
  const t = await getTranslations('EmployeeTeamCalendar');
  const payroll = await getTranslations('OwnerPayroll');
  const holidayName = (date: string) => {
    const key = holidays.find((holiday) => holiday.date === date)?.key;
    return key ? payroll(`holiday.${key}`) : shortenedDays.includes(date) ? t('shortenedDay') : null;
  };
  // Dates are plain days, so they are formatted in UTC; times are instants in the tenant's zone.
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const month = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
  const monthOf = (date: string) => month.format(new Date(`${date}T00:00:00Z`));
  const months = [...new Set(dates.map(monthOf))];
  const full = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const time = timeFormat(locale, timeZone);
  // "08–16" rather than "08:00–16:00" in compact mode: a column is a thumb wide.
  const short = (instant: string) => time.format(new Date(instant)).replace(/[:.]00$/, '');
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  // Start to end less the planned unpaid break (ADR 0059).
  const length = (shift: { startsAt: string; endsAt: string; breakMinutes?: number }) =>
    hours.format(shiftHours(shift));
  const href = (view: { personal: boolean; position: string | null; month?: string | null }) => {
    const query = new URLSearchParams();
    if (view.personal) query.set('view', 'personal');
    if (view.position) query.set('position', view.position);
    const month = view.month === undefined ? picked : view.month;
    if (month) query.set('month', month);
    return `/employee/calendar${query.size ? `?${query}` : ''}`;
  };
  const option = 'flex min-h-11 touch-manipulation items-center rounded-md px-3 text-sm [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
  // While the calendar picker is open, the summary's ::before covers the screen: a tap outside
  // lands on the summary and closes the panel, with no script.
  const trigger = `${option} relative z-20 cursor-pointer list-none gap-1.5 border border-zinc-300 before:fixed before:inset-0 before:z-10 before:hidden before:cursor-default before:content-[''] dark:border-zinc-700 [&::-webkit-details-marker]:hidden [[open]>&]:border-zinc-500 [[open]>&]:bg-zinc-200 [[open]>&]:font-semibold [[open]>&]:z-10 [[open]>&]:before:block dark:[[open]>&]:border-zinc-500 dark:[[open]>&]:bg-zinc-800`;
  const chevron = <CaretDown size={14} {...icon} className="shrink-0 [[open]>summary>&]:rotate-180" />;
  // Above the closed triggers, which would otherwise paint over an open panel.
  const panel = 'absolute z-30 mt-2 rounded-md border border-zinc-300 bg-zinc-50 p-2 shadow-lg dark:border-zinc-700 dark:bg-zinc-950';
  const initials = initialsFor(groups.flatMap((group) => group.rows.map((row) => row.person)), locale);
  const name = (row: TeamGroup['rows'][number]) =>
    row.mine ? t('you') : `${row.person.firstName} ${row.person.lastName.slice(0, 1)}.`;
  const monthYear = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
  // What the grid covers, for captions and empty states: `next` is the four weeks from today.
  const period = picked ? monthYear.format(new Date(`${picked}-01T00:00:00Z`)) : 'next';
  // The picker opens on the year in view, and its arrows keep the month.
  const [year, monthIndex] = (picked ?? dates[0].slice(0, 7)).split('-').map(Number);
  const monthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
  const displayedMonth = monthYear.format(new Date(`${picked ?? dates[0].slice(0, 7)}-01T00:00:00Z`));
  const pickerLabel = `${displayedMonth}, ${t('chooseMonth')}`;
  const adjacentMonth = (offset: number) => {
    const date = new Date(Date.UTC(year, monthIndex - 1 + offset, 1));
    return monthKey(date.getUTCFullYear(), date.getUTCMonth() + 1);
  };

  return (
    <section aria-labelledby="team-calendar">
      <CloseOnEscape name={MENU} />
      <h2 id="team-calendar" className="sr-only">{personal ? t('titlePersonal') : t('title')}</h2>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          {year > 2000 || monthIndex > 1 ? <Link href={href({ personal, position, month: adjacentMonth(-1) })} scroll={false} aria-label={t('previousMonth')} title={t('previousMonth')} className={`${option} ${motion.dayTrigger} min-w-11 justify-center border border-zinc-300 dark:border-zinc-700`}><CaretLeft size={18} {...icon} /></Link> : <span aria-hidden className="size-11 shrink-0" />}
          <details key={`month-${picked ?? ''}-${position ?? ''}`} name={MENU} className={`${motion.headerDisclosure} relative z-30 min-w-0 flex-1`}>
            <summary className={`${trigger} ${motion.dayTrigger} justify-center`} aria-label={position ? `${pickerLabel}, ${t('filterActive')}: ${position}` : pickerLabel} title={pickerLabel}>
              <CalendarBlank size={18} {...icon} className="shrink-0" />
              <span className="min-w-0 truncate first-letter:uppercase">{displayedMonth}</span>
              {position && <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-[var(--on-accent)]">1</span>}
              {chevron}
            </summary>
            <nav aria-label={t('chooseMonth')} className={`${panel} left-0 max-h-[min(70dvh,32rem)] w-[min(18rem,calc(100vw-3rem))] overflow-y-auto`}>
              <div className="flex items-center justify-between border-b border-zinc-300 pb-2 dark:border-zinc-700">
                {year > 2000
                  ? <Link href={href({ personal, position, month: monthKey(year - 1, monthIndex) })} scroll={false} aria-label={t('previousYear')} title={t('previousYear')} className={`${option} min-w-11 justify-center`}><CaretLeft size={16} {...icon} /></Link>
                  : <span className="size-11" />}
                <span className="font-mono text-sm font-semibold tabular-nums">{year}</span>
                {year < 2100
                  ? <Link href={href({ personal, position, month: monthKey(year + 1, monthIndex) })} scroll={false} aria-label={t('nextYear')} title={t('nextYear')} className={`${option} min-w-11 justify-center`}><CaretRight size={16} {...icon} /></Link>
                  : <span className="size-11" />}
              </div>
              <ul className="grid grid-cols-3 gap-1 py-2">
                {Array.from({ length: 12 }, (_, index) => monthKey(year, index + 1)).map((key) => (
                  <li key={key}>
                    <Link href={href({ personal, position, month: key })} scroll={false} aria-current={key === picked ? 'date' : undefined}
                      className={`${option} justify-center first-letter:uppercase ${key === picked ? 'bg-accent font-semibold text-[var(--on-accent)]' : ''}`}>
                      {monthName.format(new Date(`${key}-01T00:00:00Z`))}
                    </Link>
                  </li>
                ))}
              </ul>
              <Link href={href({ personal, position, month: null })} scroll={false} aria-current={picked ? undefined : 'date'}
                className={`${option} justify-center border-t border-zinc-300 font-medium dark:border-zinc-700`}>
                {t('today')}
              </Link>
              {positions.length > 1 && <div className="border-t border-zinc-300 pt-1 dark:border-zinc-700">
                <p id="team-calendar-position" className="px-3 py-1 text-xs font-semibold text-zinc-600 dark:text-zinc-400">{t('position')}</p>
                <ul aria-labelledby="team-calendar-position">
                  {[null, ...positions].map((choice) => <li key={choice ?? ''}>
                    <Link href={href({ personal, position: choice })} scroll={false} aria-current={choice === position ? 'page' : undefined}
                      className={`${option} ${choice === position ? 'bg-zinc-200 font-semibold dark:bg-zinc-800' : ''}`}>
                      {choice ?? t('allPositions')}
                    </Link>
                  </li>)}
                </ul>
              </div>}
            </nav>
          </details>
          {year < 2100 || monthIndex < 12 ? <Link href={href({ personal, position, month: adjacentMonth(1) })} scroll={false} aria-label={t('nextMonth')} title={t('nextMonth')} className={`${option} ${motion.dayTrigger} min-w-11 justify-center border border-zinc-300 dark:border-zinc-700`}><CaretRight size={18} {...icon} /></Link> : <span aria-hidden className="size-11 shrink-0" />}
        </div>
        <div className="flex items-center justify-between gap-2">
          <form action={setLayout} className="flex rounded-md border border-zinc-300 p-0.5 dark:border-zinc-700" aria-label={t('layoutLabel')}>
            <KeepMonth to={layout === 'month' && !monthInAddress && picked ? href({ personal, position }) : null} />
            {(['strip', 'month'] as const).map((choice) => <button key={choice} type="submit" name="layout" value={choice} aria-pressed={layout === choice} disabled={layout === choice}
              aria-label={t(choice === 'strip' ? 'fourWeeks' : 'monthView')} title={t(choice === 'strip' ? 'fourWeeks' : 'monthView')}
              className={`${option} ${motion.dayTrigger} min-w-11 flex-col justify-center px-1 text-xs leading-3 ${layout === choice ? 'bg-zinc-200 font-semibold dark:bg-zinc-800' : ''}`}>
              {choice === 'strip' ? <Columns size={16} {...icon} /> : <GridFour size={16} {...icon} />}
              <span className="whitespace-nowrap">{t(choice === 'strip' ? 'fourWeeks' : 'monthView')}</span>
            </button>)}
          </form>
          <nav aria-label={t('viewLabel')} className="flex rounded-md border border-zinc-300 p-0.5 dark:border-zinc-700">
            {(['personal', 'team'] as const).map((view) => {
              const current = (view === 'personal') === personal;
              const shortLabel = t(view === 'personal' ? 'personalShort' : 'teamShort');
              const accessibleLabel = `${shortLabel}, ${t(view)}`;
              return <Link key={view} href={href({ personal: view === 'personal', position })} scroll={false} aria-label={accessibleLabel} title={accessibleLabel} aria-current={current ? 'page' : undefined}
                className={`${motion.dayTrigger} inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center gap-1 rounded min-[390px]:px-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${current ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-950' : 'text-zinc-600 dark:text-zinc-400'}`}>
                {view === 'personal' ? <User size={18} {...icon} /> : <Users size={18} {...icon} />}
                <span className="hidden min-[390px]:inline">{shortLabel}</span>
              </Link>;
            })}
          </nav>
          <form action={setCompact}>
            <button type="submit" name="compact" value={compact ? 'off' : 'on'} role="switch" aria-checked={compact} aria-label={t('compact')} title={t('compact')}
              className={`${option} ${motion.dayTrigger} min-w-11 justify-center border border-zinc-300 dark:border-zinc-700 ${compact ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`}>
              <ArrowsInSimple size={18} {...icon} />
            </button>
          </form>
        </div>
      </div>
      {groups.length > 0 && groups.every(group => group.rows.every(row => row.cells.every(cell => cell.length === 0))) && <p className="mt-6 text-base leading-7 text-zinc-600 dark:text-zinc-400">
        {personal ? position ? t('personalEmptyRole', { role: position }) : t('personalEmpty') : t('teamEmpty')}
      </p>}
      {groups.length === 0 ? (
        <p className="mt-6 text-base leading-7 text-zinc-600 dark:text-zinc-400">
          {personal
            ? position ? t('personalEmptyRole', { role: position }) : t('personalEmpty')
            : t('teamEmpty')}
        </p>
      ) : layout === 'month' ? (
        <TeamCalendarMonth dates={dates} today={today} groups={groups} initials={initials} offerable={offerable} offers={offers} display={display} holidayName={holidayName} holidays={holidays}
          caption={personal ? t('captionPersonal', { period }) : t('caption', { period })} timeZone={timeZone} locale={locale} editable={Boolean(data)} entries={entries} blockedDates={blockedDates} />
      ) : !picked && data ? (
        <ContinuousTeamCalendar key={JSON.stringify(entries)} initial={data} entries={entries} blockedDates={blockedDates} compact={compact} personal={personal} position={position} offerable={[...offerable]} offers={offers} locale={locale} />
      ) : (
      // `relative` keeps the absolutely positioned screen-reader labels inside
      // the scroller; without it they widen the page past the phone. On a
      // phone the grid runs past the shell's 1.5rem gutter to the screen's
      // edges, so the days visibly carry on to the right.
      <TeamCalendarScroller storageKey={`team-calendar-scroll:${dates[0]}`} startAtToday={Boolean(picked && today)} label={personal ? t('scrollLabelPersonal') : t('scrollLabel')}
        className="relative -mx-[var(--gutter)] mt-3 overflow-x-auto overscroll-x-contain border-y border-zinc-300 [scrollbar-width:thin] sm:mx-0 sm:rounded-md sm:border dark:border-zinc-700">
        <table className="border-separate border-spacing-0 text-left">
          <caption className="sr-only">{personal ? t('captionPersonal', { period }) : t('caption', { period })}</caption>
          <thead>
            <tr>
              {/* The month of the first day in view, kept current by the
                  scroller; the day headers only mark where a month starts. */}
              <th scope="col" className={`${sticky} border-b border-zinc-300 py-2 pl-2 pr-1 text-left align-bottom font-normal sm:px-2 dark:border-zinc-700`}>
                <span className="sr-only">{t('person')}</span>
                {months.map((label) => (
                  <span key={label} aria-hidden data-month-label={label} hidden={label !== months[0]}
                    className="block text-xs font-medium text-zinc-600 first-letter:uppercase dark:text-zinc-400">{label}</span>
                ))}
              </th>
              <th aria-hidden className="border-b border-r border-zinc-300 dark:border-zinc-700" />
              {dates.map((date, index) => {
                const day = new Date(`${date}T00:00:00Z`);
                const isToday = date === today;
                const weekend = day.getUTCDay() === 0 || day.getUTCDay() === 6;
                const holiday = holidayName(date);
                return (
                  <th key={date} scope="col" aria-current={isToday ? 'date' : undefined} data-month={monthOf(date)}
                    className={`${compact ? 'min-w-14' : 'min-w-14 sm:min-w-16'} border-b border-zinc-300 px-1 py-2 text-center font-normal dark:border-zinc-700 ${holidays.some(item => item.date === date) ? 'bg-sky-100 dark:bg-sky-950' : weekend ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}>
                    <span className="sr-only">{holiday ? `${full.format(day)}, ${holiday}` : full.format(day)}</span>
                    <span aria-hidden className={`block text-xs ${isToday ? 'font-semibold text-zinc-950 dark:text-zinc-50' : 'text-zinc-600 dark:text-zinc-400'}`}>
                      {isToday ? t('today') : weekday.format(day)}
                    </span>
                    <span aria-hidden className="block whitespace-nowrap font-mono text-sm tabular-nums">
                      <span className={isToday ? 'font-semibold underline decoration-accent decoration-2 underline-offset-4' : ''}>{day.getUTCDate()}</span>
                      {(index === 0 || day.getUTCDate() === 1) && <> <span className="text-xs text-zinc-600 dark:text-zinc-400">{month.format(day)}</span></>}
                    </span>
                    {holiday && <span aria-hidden title={holiday} className="mx-auto block max-w-14 truncate text-[0.6875rem] font-medium leading-4">{holiday}</span>}
                  </th>
                );
              })}
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.role}>
              {group.role && <tr>
                <th scope="rowgroup" colSpan={dates.length + 2} className="border-b border-zinc-300 bg-zinc-100 p-0 text-left dark:border-zinc-700 dark:bg-zinc-900">
                  <span className="sticky left-0 inline-block py-1.5 pl-2 pr-2 sm:px-3 text-xs font-semibold text-zinc-700 dark:text-zinc-300">{group.role}</span>
                </th>
              </tr>}
              {group.rows.map((row) => (
                <tr key={row.person.id} data-team-person={row.person.id} className={rowMotion.row}>
                  <th scope="row" className={`${sticky} border-b border-zinc-300 ${compact ? 'py-1' : 'py-1 sm:py-2'} pl-2 pr-1 sm:px-2 dark:border-zinc-700`}>
                    <span aria-hidden
                      className={`flex ${compact ? 'h-7 min-w-7' : 'h-7 min-w-7 sm:h-9 sm:min-w-9'} w-fit items-center justify-center whitespace-nowrap rounded-full px-1 text-xs font-semibold ${row.mine ? 'bg-accent text-[var(--on-accent)]' : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'}`}>
                      {initials.get(row.person.id)}
                    </span>
                    <span className="sr-only">{name(row)}</span>
                  </th>
                  {/* The name is visible, not a tooltip: a colleague scanning the
                      week has to see who works, and initials alone collide on
                      any real roster. It is its own column so it scrolls away
                      under the initials, giving the days the room. */}
                  <td aria-hidden className="border-b border-r border-zinc-300 pr-1 sm:pr-3 dark:border-zinc-700">
                    <span title={`${row.person.firstName} ${row.person.lastName}`}
                      className={`block max-w-16 truncate text-xs leading-5 sm:max-w-36 sm:text-sm ${row.mine ? 'font-semibold' : 'font-normal'}`}>
                      {name(row)}
                    </span>
                  </td>
                  {row.cells.map((cell, index) => (
                    <td key={dates[index]} data-date={dates[index]} className="relative border-b border-zinc-300 p-1 align-top dark:border-zinc-700">
                      {data && row.mine && !blockedDates.includes(dates[index]) && (!row.unavailable[index] || entries.some(entry => entry.date === dates[index])) && <TimelineAvailability date={dates[index]} entry={entries.find(entry => entry.date === dates[index])} />}
                      {row.mine && blockedDates.includes(dates[index]) && !row.unavailable[index] && <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('managedAvailability')}</p>}
                      {row.unavailable[index] && (
                        <p className={`pointer-events-none absolute inset-0 flex items-center justify-center rounded bg-zinc-100 text-zinc-500 last:mb-0 [background-image:repeating-linear-gradient(135deg,transparent_0_6px,var(--color-zinc-200)_6px_7px)] dark:bg-zinc-900 dark:text-zinc-400 dark:[background-image:repeating-linear-gradient(135deg,transparent_0_6px,var(--color-zinc-800)_6px_7px)]`}>
                          <X size={compact ? 14 : 18} {...icon} />
                          <span className="sr-only">{t('unavailable')}</span>
                        </p>
                      )}
                      {cell.length === 0
                        ? !row.unavailable[index] && <span className="sr-only">{t('off')}</span>
                        : (display === 'names_all_day' && !row.mine ? cell.slice(0, 1) : cell).map((shift) => {
                          const names = display !== 'times';
                          const facts = names ? (
                            <>
                              <span aria-hidden={row.mine ? undefined : true} className="block max-w-20 break-words text-xs font-medium leading-4">{row.mine ? name(row) : row.person.firstName}</span>
                              <span className="sr-only">{`${time.format(new Date(shift.startsAt))}–${time.format(new Date(shift.endsAt))}`}</span>
                            </>
                          ) : compact ? (
                            <>
                              <span className="block whitespace-nowrap font-mono text-xs font-medium tabular-nums">{`${short(shift.startsAt)}–${short(shift.endsAt)}`}</span>
                              {!group.role && <span className="block max-w-20 break-words text-xs leading-4">{shift.roleName}</span>}
                              {showLocation && <span className="block max-w-20 break-words text-xs leading-4">{shift.locationName}</span>}
                            </>
                          ) : (
                            <>
                              <span className="block whitespace-nowrap font-mono text-xs font-medium tabular-nums sm:hidden">{`${short(shift.startsAt)}–${short(shift.endsAt)}`}</span>
                              <span className="hidden whitespace-nowrap font-mono text-xs font-medium leading-4 tabular-nums sm:block">
                                {`${time.format(new Date(shift.startsAt))}–`}<br />{time.format(new Date(shift.endsAt))}
                              </span>
                              <span className="mt-1 hidden whitespace-nowrap text-[0.6875rem] leading-4 tabular-nums sm:block">{t('hours', { hours: length(shift) })}</span>
                              {!group.role && <span className="block max-w-20 break-words text-xs leading-4">{shift.roleName}</span>}
                              {showLocation && <span className="block max-w-20 break-words text-xs leading-4">{shift.locationName}</span>}
                            </>
                          );
                          const chip = `mb-1 rounded last:mb-0 ${compact || names ? 'px-1 py-0.5 text-center' : 'px-1.5 py-1 text-left'} ${row.mine ? 'bg-accent text-[var(--on-accent)]' : 'bg-zinc-200 dark:bg-zinc-800'}`;
                          return row.mine
                            ? <ShiftDetails key={shift.id} shift={shift} offerable={offerable.has(shift.id)} offer={offers[shift.id]} locale={locale} timeZone={timeZone} day={dates[index]} style={personStripe(row.person.color)} className={`${chip} flex flex-col justify-center text-left`}>{facts}</ShiftDetails>
                            : <p key={shift.id} className={chip} style={personStripe(row.person.color)} title={display === 'names_in_slots' ? `${short(shift.startsAt)}–${short(shift.endsAt)}` : undefined}>{facts}</p>;
                        })}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </TeamCalendarScroller>
      )}
    </section>
  );
}
