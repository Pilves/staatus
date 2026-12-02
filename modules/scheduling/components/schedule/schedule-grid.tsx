import { pageRequest } from '@/lib/auth/page-request';
import { BuilderRoster } from './builder-roster';
import { getBuilderAvailability } from '../../server/builder-availability';
import builderStyles from './builder-roster.module.css';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { CaretLeft, CaretRight, UserCheck, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { dayFormat, formatDateRange } from '@/lib/i18n/dates';
import type { GridDay, GridShift, ScheduleGridView } from '@/modules/scheduling/server/grid';
import { scheduleHref, schedulePeople, scheduleView, type SchedulePerson } from '@/modules/scheduling/server/schedule-view';
import { DateJump } from './date-jump';
import { AddShiftButton, PlanShiftButton, ShiftCard, ShiftPanel, type ShiftEditing } from './shift-panel';
import type { CoverageShortfall } from '@/modules/scheduling/server/coverage-calendar';

const control = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 text-sm font-medium hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:hover:bg-zinc-900';

/** Two views of one immutable publishing scope; only navigation and the panel need browser state. */
export async function ScheduleGrid({ grid, period, people, edit, status, query, gaps }: {
  grid: ScheduleGridView;
  period: { id: string; startDate: string; endDate: string; previousVersionId: string | null };
  people: SchedulePerson[] | null;
  edit?: ShiftEditing | null;
  status?: string;
  query: { view?: string; date?: string; shift?: string };
  /**
   * Staffing-target windows on the selected day with no shift behind them
   * (the Overview's "plan missing shifts" lands here). Null when unread.
   */
  gaps?: CoverageShortfall[] | null;
}) {
  const t = await getTranslations('ScheduleGrid');
  const creation = await getTranslations('ScheduleCreation');
  const v = await getTranslations('ScheduleViews');
  const m = await getTranslations('M18Schedule');
  const locale = await getLocale();
  const availabilityRead = await getBuilderAvailability(await pageRequest(), period.id).catch(() => null);
  const availability = availabilityRead && 'availability' in availabilityRead ? availabilityRead.availability : null;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: grid.timeZone }).format(new Date());
  const model = scheduleView(grid, period, query, today);
  const path = `/owner/periods/${encodeURIComponent(period.id)}`;
  const href = (date: string, view = model.view) => scheduleHref(path, view, date);
  const date = (value: string) => new Date(`${value}T00:00:00Z`);
  const fullDate = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const monthLabel = dayFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const roster = schedulePeople(people ?? [], model.shifts, locale);
  const reachable = (day: GridDay) => day.inPeriod || day.shifts.length > 0;
  const open = (day: GridDay) => day.shifts.filter((shift) => shift.isOpen).length;
  const selected = model.selectedDay;
  const selectedShifts = [...selected.shifts].sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || a.startsAt - b.startsAt);
  const currentHeading = model.view === 'month'
    ? monthLabel.format(date(model.date))
    : formatDateRange(locale, model.week[0].date, model.week[6].date);

  const arrow = (target: string | null, direction: 'previous' | 'next') => {
    const contents = <>{direction === 'previous' ? <CaretLeft size={18} {...icon} /> : <CaretRight size={18} {...icon} />}<span className="sr-only">{v(`${direction}_${model.view}`)}</span></>;
    return target
      ? <Link href={href(target)} scroll={false} className={control}>{contents}</Link>
      : <button type="button" disabled className={`${control} cursor-not-allowed opacity-40`}>{contents}</button>;
  };

  function cellShifts(shifts: GridShift[]) {
    const cards = (items: GridShift[]) => <ul className="space-y-1.5">{items.map((shift) => <li key={shift.id}><ShiftCard shift={shift} compact /></li>)}</ul>;
    return <>
      {cards(shifts.slice(0, 2))}
      {shifts.length > 2 && <details className="mt-1.5">
        <summary className="min-h-11 cursor-pointer rounded-sm py-2 text-xs font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{v('moreShifts', { count: shifts.length - 2 })}</summary>
        {cards(shifts.slice(2))}
      </details>}
    </>;
  }

  // Only the selected day's, and only for a day the period covers.
  const dayGaps = (gaps ?? []).filter((gap) => gap.date === selected.date && selected.inPeriod);
  function planningGaps() {
    if (dayGaps.length === 0) return null;
    const count = dayGaps.reduce((sum, gap) => sum + gap.missing, 0);
    return (
      <section aria-labelledby="schedule-gaps" className="mt-4 rounded-lg border border-amber-600 bg-amber-100/70 p-4 text-sm leading-6 dark:border-amber-500 dark:bg-amber-950/40">
        <h2 id="schedule-gaps" className="flex items-start gap-2 font-medium text-amber-900 dark:text-amber-100">
          <WarningCircle size={16} {...icon} className="mt-1 shrink-0" />
          <span>{fullDate.format(date(selected.date))}: {t('planGapsTitle', { count })}</span>
        </h2>
        <ul className="mt-2 divide-y divide-amber-600/30">
          {dayGaps.map((gap) => (
            <li key={`${gap.roleId}|${gap.startTime}|${gap.endTime}`} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
              <span className="min-w-0 break-words">
                {gap.roleName} · <span className="font-mono whitespace-nowrap tabular-nums">{gap.startTime}–{gap.endTime}</span>
                {' '}<span className="font-medium text-amber-900 dark:text-amber-200">{t('planGapNeeded', { count: gap.missing })}</span>
              </span>
              {edit && <PlanShiftButton date={gap.date} prefill={{ roleId: gap.roleId, start: gap.startTime, end: gap.endTime }} label={t('planGapAdd')} name={t('planGapAddName', { role: gap.roleName, start: gap.startTime, end: gap.endTime })} />}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-zinc-800 dark:text-zinc-200">{t(edit ? 'planGapDraftHelp' : 'planGapPublishedHelp')}</p>
      </section>
    );
  }

  function dayAgenda() {
    return (
      <section aria-labelledby="schedule-selected-day" className={`mt-4 ${model.view === 'week' ? 'lg:hidden' : ''}`}>
        <div className="flex items-center justify-between gap-3 border-b border-zinc-300 pb-3 dark:border-zinc-700">
          <div>
            <h3 id="schedule-selected-day" className="text-base font-medium">{fullDate.format(date(selected.date))}</h3>
            {selected.shifts.length > 0 && <p className="mt-1 text-sm text-zinc-700 dark:text-zinc-300">{v('daySummary', { assigned: selected.shifts.length - open(selected), open: open(selected) })}</p>}
          </div>
          {selected.inPeriod && <AddShiftButton date={selected.date} />}
        </div>
        {!selected.inPeriod && <p className="mt-3 text-sm text-zinc-700 dark:text-zinc-300">{t('outsidePeriod')}</p>}
        {selectedShifts.length === 0
          ? <p className="py-6 text-sm text-zinc-700 dark:text-zinc-300">{v('noShiftsDay')}</p>
          : <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:max-h-96 lg:overflow-y-auto xl:grid-cols-3">
            {selectedShifts.map((shift) => <li key={shift.id}><ShiftCard shift={shift} /></li>)}
          </ul>}
        {model.view === 'month' && <Link href={href(selected.date, 'week')} scroll={false} className="mt-3 inline-flex min-h-11 items-center rounded-md text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{v('openWeek')}</Link>}
      </section>
    );
  }

  return (
    <ShiftPanel edit={edit ?? null} status={status} shifts={model.shifts}>
      {grid.totals.shifts === 0 && edit && <p className="my-3 text-sm leading-6">{creation('empty')} <Link className="underline underline-offset-4" href={`/owner/locations/${encodeURIComponent(edit.locationId)}/staffing`}>{creation('staffing')}</Link></p>}
      {planningGaps()}
      <BuilderRoster grid={grid} period={period} people={people} roles={edit?.roles ?? []} query={query} availability={availability} today={today} editable={Boolean(edit)} idle={status === 'idle'} periodLabel={formatDateRange(locale, period.startDate, period.endDate)} weekLabel={formatDateRange(locale, model.week[0].date, model.week[6].date)} />
      <section aria-labelledby="schedule-view-heading" className={`mt-4 ${builderStyles.mobileFallback}`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-300 pb-3 dark:border-zinc-700">
          <div className="flex w-full items-center justify-between gap-1 sm:w-auto">
            {arrow(model.previous, 'previous')}
            <h2 id="schedule-view-heading" className="text-center text-lg font-medium">{currentHeading}</h2>
            {arrow(model.next, 'next')}
          </div>
          <div className="flex items-center gap-2">
            {model.today
              ? <Link href={href(model.today)} scroll={false} className={`${control} border border-zinc-500`}>{v('today')}</Link>
              : <button type="button" disabled className={`${control} cursor-not-allowed border border-zinc-500 opacity-40`}>{v('today')}</button>}
            <DateJump path={path} view={model.view} date={model.date} min={model.from} max={model.to} label={v('jumpDate')} go={v('go')} trigger={m('date')} />
          </div>
          <div className="ml-auto flex rounded-md border border-zinc-500 p-0.5" aria-label={v('view')}>
            {(['week', 'month'] as const).map((view) => <Link key={view} href={href(model.date, view)} scroll={false}
              aria-current={model.view === view ? 'page' : undefined}
              className={`${control} ${model.view === view ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`}>{v(view)}</Link>)}
          </div>
        </div>
        {/* A disabled button's title is invisible to keyboard/AT users (disabled
            controls sit outside the tab order); this line carries the same
            reason where everyone can read it. */}
        {!model.today && <p className="pt-2 text-xs text-zinc-700 dark:text-zinc-300">{v('todayOutside')}</p>}

        {people === null && <p role="status" className="mb-3 text-sm">{v('rosterUnavailable')}</p>}
        {grid.totals.shifts === 0 && !edit && <p className="mb-4 text-sm leading-6">{t('empty')}</p>}

        {model.view === 'week' ? (
          <>
            <div className="my-2 hidden flex-wrap gap-4 text-xs text-zinc-700 lg:flex dark:text-zinc-300">
              <span className="inline-flex items-center gap-1"><UserCheck size={14} {...icon} />{v('assigned')}</span>
              <span className="inline-flex items-center gap-1 text-amber-900 dark:text-amber-200"><WarningCircle size={14} {...icon} />{t('open')}</span>
            </div>
            <nav aria-label={v('weekDays')} className="grid grid-cols-7 border-y border-zinc-300 lg:hidden dark:border-zinc-700">
              {model.week.map((day) => {
                const contents = <><span className="text-xs">{t(`weekday${day.weekday}`)}</span><span className="font-mono text-base tabular-nums">{Number(day.date.slice(8))}</span>{open(day) > 0 && <span className="flex items-center gap-0.5 text-xs text-amber-900 dark:text-amber-200"><WarningCircle size={12} {...icon} />{open(day)}<span className="sr-only"> {t('open')}</span></span>}</>;
                return reachable(day)
                  ? <Link key={day.date} href={href(day.date)} scroll={false} aria-current={day.date === model.date ? 'date' : undefined}
                    className={`flex min-h-20 min-w-0 flex-col items-center justify-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-accent ${day.date === model.date ? 'bg-zinc-200 font-medium dark:bg-zinc-800' : ''}`}>{contents}<span className="sr-only">{fullDate.format(date(day.date))}. {v('daySummary', { assigned: day.shifts.length - open(day), open: open(day) })}</span></Link>
                  : <span key={day.date} className="flex min-h-20 min-w-0 flex-col items-center justify-center gap-1 text-zinc-600 dark:text-zinc-400">{contents}<span className="sr-only">{t('outsidePeriod')}</span></span>;
              })}
            </nav>
            <div className="relative hidden max-h-[70dvh] overflow-auto lg:block">
              <table className="w-full table-fixed border-collapse text-sm">
                <caption className="sr-only">{v('rosterCaption', { range: currentHeading })}</caption>
                <thead className="sticky top-0 z-20 bg-zinc-50 dark:bg-zinc-950">
                  <tr className="border-y border-zinc-300 dark:border-zinc-700">
                    <th scope="col" className="sticky left-0 z-10 w-40 bg-zinc-50 p-3 text-left font-medium dark:bg-zinc-950">
                      {v('person')}<span className="mt-1 block text-xs font-normal text-zinc-700 dark:text-zinc-300">{v('periodHours')}</span>
                    </th>
                    {model.week.map((day) => <th scope="col" key={day.date} className={`p-2 text-left align-top font-normal ${day.date === model.date ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}>
                      <div className="flex items-center justify-between gap-1">
                        <span aria-current={day.date === today ? 'date' : undefined} className={`${day.date === today ? 'underline decoration-accent decoration-2 underline-offset-4' : ''} ${day.inPeriod ? '' : 'text-zinc-600 dark:text-zinc-400'}`}>
                          <span className="block text-xs">{t(`weekday${day.weekday}`)}</span><span className="font-mono text-xl tabular-nums">{Number(day.date.slice(8))}</span>
                        </span>
                        {day.inPeriod && <AddShiftButton date={day.date} />}
                      </div>
                      {!day.inPeriod && <span className="sr-only">{t('outsidePeriod')}</span>}
                    </th>)}
                  </tr>
                </thead>
                <tbody>
                  <tr id="first-open" className="border-b border-zinc-300 dark:border-zinc-700">
                    <th scope="row" className="sticky left-0 z-10 bg-zinc-50 p-3 text-left align-top font-medium text-amber-900 dark:bg-zinc-950 dark:text-amber-200">
                      <span className="flex items-center gap-1"><WarningCircle size={16} {...icon} />{v('openRow')}</span>
                    </th>
                    {model.week.map((day) => <td key={day.date} className="border-l border-zinc-200 p-1.5 align-top dark:border-zinc-800">
                      {day.shifts.some((shift) => shift.isOpen)
                        ? cellShifts(day.shifts.filter((shift) => shift.isOpen))
                        : <span className="block px-1 py-2 text-zinc-600 dark:text-zinc-400"><span aria-hidden>—</span><span className="sr-only">{v('noOpenDay')}</span></span>}
                    </td>)}
                  </tr>
                  {roster.map((person) => <tr key={person.id} className="border-b border-zinc-300 dark:border-zinc-700">
                    <th scope="row" className="sticky left-0 z-10 bg-zinc-50 p-3 text-left align-top font-medium dark:bg-zinc-950">
                      <span className="[overflow-wrap:anywhere]">{person.name}</span><span className="mt-1 block font-mono text-xs font-normal tabular-nums text-zinc-700 dark:text-zinc-300">{v('hours', { hours: hours.format(person.hours) })}</span>
                    </th>
                    {model.week.map((day) => {
                      const shifts = day.shifts.filter((shift) => shift.employeeId === person.id);
                      return <td key={day.date} className="border-l border-zinc-200 p-1.5 align-top dark:border-zinc-800">
                        {shifts.length > 0
                          ? cellShifts(shifts)
                          : <span className="block px-1 py-2 text-zinc-600 dark:text-zinc-400"><span aria-hidden>—</span><span className="sr-only">{v('noShiftsDay')}</span></span>}
                      </td>;
                    })}
                  </tr>)}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div>
            <div className="my-2 flex flex-wrap gap-4 text-xs text-zinc-700 dark:text-zinc-300">
              <span className="inline-flex items-center gap-1"><UserCheck size={14} {...icon} />{v('assigned')}</span>
              <span className="inline-flex items-center gap-1 text-amber-900 dark:text-amber-200"><WarningCircle size={14} {...icon} />{t('open')}</span>
              <span>{v('monthScope')}</span>
            </div>
            <ol aria-label={v('monthCalendar', { month: currentHeading })} className="grid grid-cols-7 overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
              {model.monthWeeks.map((day, index) => {
                const available = reachable(day);
                const content = <>
                  {index < 7 && <span className="mb-1 block text-xs text-zinc-700 dark:text-zinc-300">{t(`weekday${day.weekday}`)}</span>}
                  <span aria-current={day.date === today ? 'date' : undefined} className={`font-mono text-sm tabular-nums sm:text-base ${day.date === today ? 'underline decoration-accent decoration-2 underline-offset-4' : ''}`}>{Number(day.date.slice(8))}</span>
                  {available && <span className="mt-1 flex flex-col gap-0.5 text-xs sm:flex-row sm:gap-3">
                    <span className="inline-flex items-center gap-0.5 font-mono tabular-nums"><UserCheck size={12} {...icon} />{day.shifts.length - open(day)}</span>
                    {open(day) > 0 && <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-amber-900 dark:text-amber-200"><WarningCircle size={12} {...icon} />{open(day)}</span>}
                  </span>}
                </>;
                return <li key={day.date} className={`min-w-0 border-b border-r border-zinc-300 dark:border-zinc-700 [&:nth-child(7n)]:border-r-0 [&:nth-last-child(-n+7)]:border-b-0 ${available ? '' : 'bg-zinc-100 dark:bg-zinc-900'}`}>
                  {available
                    ? <Link href={href(day.date)} scroll={false} aria-current={day.date === model.date ? 'date' : undefined}
                      className={`block min-h-24 p-1.5 focus-visible:relative focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:p-3 ${day.date === model.date ? 'bg-zinc-200 dark:bg-zinc-800' : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'}`}>{content}<span className="sr-only">{fullDate.format(date(day.date))}. {v('daySummary', { assigned: day.shifts.length - open(day), open: open(day) })}</span></Link>
                    : <span className="block min-h-24 p-1.5 text-zinc-600 sm:p-3 dark:text-zinc-400">{content}<span className="sr-only">{t('outsidePeriod')}</span></span>}
                </li>;
              })}
            </ol>
          </div>
        )}
        {dayAgenda()}
      </section>
    </ShiftPanel>
  );
}
