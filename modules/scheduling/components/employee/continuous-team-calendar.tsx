'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { personStripe } from '@/lib/people/person-color';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import { addDays } from '@/lib/dates';
import { initialsFor, teamCalendarView } from '@/modules/scheduling/server/team-calendar-view';
import { shiftHours } from '@/modules/scheduling/rules/interval';
import { TeamCalendarScroller } from './team-calendar-scroller';
import { TimelineAvailability } from './timeline-availability';
import { ShiftDetails } from './shift-details';
import type { PendingOffer } from './offer-mark';
import type { MyAvailabilityEntry } from '@/modules/scheduling/server/employee-availability';
import type { listTeamCalendar } from '@/modules/scheduling/server/team-calendar';

type Data = Exclude<Awaited<ReturnType<typeof listTeamCalendar>>, { error: unknown }>;
const sticky = 'sticky left-0 z-[1] bg-zinc-50 dark:bg-zinc-950 [[data-scrolled]_&]:shadow-[inset_-1px_0_var(--color-zinc-300)] dark:[[data-scrolled]_&]:shadow-[inset_-1px_0_var(--color-zinc-700)]';

export function ContinuousTeamCalendar({ initial, entries, blockedDates, compact, personal, position, offerable, offers = {}, locale }: {
  initial: Data; entries: MyAvailabilityEntry[]; blockedDates: string[]; compact: boolean; personal: boolean; position: string | null; offerable: string[]; offers?: Record<string, PendingOffer>; locale: string;
}) {
  const t = useTranslations('EmployeeTeamCalendar');
  const payroll = useTranslations('OwnerPayroll');
  const [data, setData] = useState(initial);
  const [days, setDays] = useState(28);
  const [failed, setFailed] = useState(false);
  const loading = useRef(false);
  const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: initial.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const loadMore = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const response = await fetch(`/api/employee/me/team-calendar?start=${addDays(todayKey, days)}`);
      if (!response.ok) throw new Error('load');
      const next = await response.json() as Data;
      setData(current => ({ ...current, people: [...new Map([...current.people, ...next.people].map(person => [person.id, person])).values()], shifts: [...current.shifts, ...next.shifts.filter(shift => !current.shifts.some(existing => existing.id === shift.id))], daysOff: [...current.daysOff, ...next.daysOff.filter(day => !current.daysOff.some(existing => existing.employeeId === day.employeeId && existing.date === day.date))], holidays: [...current.holidays, ...next.holidays.filter(day => !current.holidays.some(existing => existing.date === day.date))], shortenedDays: [...new Set([...current.shortenedDays, ...next.shortenedDays])] }));
      setDays(current => current + 28); setFailed(false);
    } catch { setFailed(true); } finally { loading.current = false; }
  }, [todayKey, days]);
  const { dates, today, groups, showLocation } = useMemo(() => teamCalendarView(data, new Date(), days, locale, { personal, position: position ?? undefined }), [data, days, locale, personal, position, todayKey]);
  const timeZone = data.timeZone;
  const display = data.display;
  const offered = new Set(offerable);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const month = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
  const monthOf = (date: string) => month.format(new Date(`${date}T00:00:00Z`));
  const months = [...new Set(dates.map(monthOf))];
  const full = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const time = timeFormat(locale, timeZone);
  const short = (instant: string) => time.format(new Date(instant)).replace(/[:.]00$/, '');
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  // Start to end less the planned unpaid break (ADR 0059).
  const length = (shift: { startsAt: string; endsAt: string; breakMinutes?: number }) => hours.format(shiftHours(shift));
  const initials = initialsFor(groups.flatMap(group => group.rows.map(row => row.person)), locale);
  const name = (row: typeof groups[number]['rows'][number]) => row.mine ? t('you') : `${row.person.firstName} ${row.person.lastName.slice(0, 1)}.`;
  const period = 'next';
  const holidayName = (date: string) => {
    const key = data.holidays.find(holiday => holiday.date === date)?.key;
    return key ? payroll(`holiday.${key}`) : data.shortenedDays.includes(date) ? t('shortenedDay') : null;
  };
  return <>
      <TeamCalendarScroller storageKey={`team-calendar-scroll:${dates[0]}`} onNearEnd={loadMore} label={personal ? t('scrollLabelPersonal') : t('scrollLabel')}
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
                    className={`${compact ? 'min-w-14' : 'min-w-14 sm:min-w-16'} border-b border-zinc-300 px-1 py-2 text-center font-normal dark:border-zinc-700 ${data.holidays.some(item => item.date === date) ? 'bg-sky-100 dark:bg-sky-950' : weekend ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}>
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
                <tr key={row.person.id} data-team-person={row.person.id}>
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
                      {row.mine && !blockedDates.includes(dates[index]) && (!row.unavailable[index] || entries.some(entry => entry.date === dates[index])) && <TimelineAvailability date={dates[index]} entry={entries.find(entry => entry.date === dates[index])} />}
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
                            ? <ShiftDetails key={shift.id} shift={shift} offerable={offered.has(shift.id)} offer={offers[shift.id]} locale={locale} timeZone={timeZone} day={dates[index]} style={personStripe(row.person.color)} className={`${chip} flex flex-col justify-center text-left`}>{facts}</ShiftDetails>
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
    {failed && <button type="button" onClick={() => void loadMore()} className="mt-2 underline" role="alert">{t('loadMoreError')}</button>}
  </>;
}
