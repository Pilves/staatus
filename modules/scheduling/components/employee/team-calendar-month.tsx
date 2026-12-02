import { getTranslations } from 'next-intl/server';
import { X } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { personStripe } from '@/lib/people/person-color';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import type { CalendarDisplay } from '@/lib/owner/calendar-display';
import type { TeamGroup } from '@/modules/scheduling/server/team-calendar-view';
import type { MyAvailabilityEntry } from '@/modules/scheduling/server/employee-availability';
import { TimelineAvailability } from './timeline-availability';
import { ShiftDetails } from './shift-details';
import type { PendingOffer } from './offer-mark';
import { EqualCalendarRows } from './equal-calendar-rows';

/**
 * The same month as a wall calendar: weeks down, Monday to Sunday across, so
 * the whole month fits a phone without scrolling sideways. A day lists the
 * employee's own shifts first, in the accent colour, then colleagues as
 * initials and hours. There is no room for a role or a length here; the
 * scrolling view keeps those.
 */
export async function TeamCalendarMonth({ dates, today, groups, initials, offerable, offers = {}, display = 'times', holidayName, holidays, caption, timeZone, locale, editable, entries, blockedDates }: {
  dates: string[];
  today: string | null;
  groups: TeamGroup[];
  initials: Map<string, string>;
  offerable: Set<string>;
  offers?: Record<string, PendingOffer>;
  display?: CalendarDisplay;
  /** A public holiday's or §53 shortened day's name, or null. */
  holidayName: (date: string) => string | null;
  holidays: { date: string; key: string }[];
  caption: string;
  timeZone: string;
  locale: string;
  editable: boolean;
  entries: MyAvailabilityEntry[];
  blockedDates: string[];
}) {
  const t = await getTranslations('EmployeeTeamCalendar');
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const full = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const time = timeFormat(locale, timeZone);
  const short = (instant: string) => time.format(new Date(instant)).replace(/[:.]00$/, '');
  const name = (row: TeamGroup['rows'][number]) => (row.mine ? t('you') : `${row.person.firstName} ${row.person.lastName}`);

  const rows = groups.flatMap((group) => group.rows);
  const mine = rows.find((row) => row.mine);
  const days = dates.map((date, index) => ({
    date,
    editable: Boolean(editable && mine && !blockedDates.includes(date) && (!mine.unavailable[index] || entries.some((entry) => entry.date === date))),
    entry: entries.find((entry) => entry.date === date),
    // Keep the unavailable marker singular even if duplicate upstream dates arrive.
    off: [...new Map(rows.filter((row) => row.unavailable[index]).map((row) => [row.person.id, row])).values()],
    shifts: rows.flatMap((row) => row.cells[index].map((shift) => ({ row, shift })))
      .sort((a, b) => Number(b.row.mine) - Number(a.row.mine)
        || (display === 'names_all_day' ? name(a.row).localeCompare(name(b.row), locale) : 0)
        || a.shift.startsAt.localeCompare(b.shift.startsAt))
      // As all-day items a colleague is named once a day, however many shifts they work; the employee's own stay one each, for details.
      .filter(({ row }, at, all) => display !== 'names_all_day' || row.mine || all.findIndex((other) => other.row.person.id === row.person.id) === at),
  }));
  const names = display !== 'times';
  // Monday first; the days before the 1st and after the last stay empty.
  const lead = (new Date(`${dates[0]}T00:00:00Z`).getUTCDay() + 6) % 7;
  const slots = [...Array.from({ length: lead }, () => null), ...days];
  const weeks = Array.from({ length: Math.ceil(slots.length / 7) }, (_, week) => Array.from({ length: 7 }, (_, day) => slots[week * 7 + day] ?? null));
  // 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, index) => weekday.format(new Date(Date.UTC(2024, 0, 1 + index))));

  return (
    <EqualCalendarRows className="-mx-[var(--gutter)] mt-3 border-y border-zinc-300 sm:mx-0 sm:rounded-md sm:border dark:border-zinc-700">
      <table className="w-full table-fixed border-separate border-spacing-0 text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {weekdays.map((label, index) => (
              <th key={label} scope="col" className={`border-b border-zinc-300 py-2 text-center text-xs font-normal text-zinc-600 dark:border-zinc-700 dark:text-zinc-400 ${index > 4 ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, index) => (
            <tr key={index} data-calendar-week>
              {week.map((day, column) => {
                const edge = `border-zinc-300 dark:border-zinc-700 ${index < weeks.length - 1 ? 'border-b' : ''} ${column < 6 ? 'border-r' : ''} ${column > 4 && (!day || !holidays.some(item => item.date === day.date)) ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`;
                if (!day) return <td key={column} aria-hidden className={edge} />;
                const isToday = day.date === today;
                const date = new Date(`${day.date}T00:00:00Z`);
                const holiday = holidayName(day.date);
                return (
                  <td key={column} data-date={day.date} aria-current={isToday ? 'date' : undefined} className={`${edge} ${holidays.some(item => item.date === day.date) ? 'bg-sky-100 dark:bg-sky-950' : ''} relative h-16 p-0.5 align-top sm:h-20 sm:p-1`}>
                    {day.editable && <div className="absolute inset-0 flex items-center justify-center before:pointer-events-none before:absolute before:right-1 before:top-0 before:text-zinc-500 before:content-['+'] [&>button]:min-w-11 [&>button>span[aria-hidden]]:hidden"><TimelineAvailability date={day.date} entry={day.entry} /></div>}
                    <p className="mb-0.5 px-0.5 font-mono text-xs tabular-nums">
                      <span aria-hidden className={isToday ? 'font-semibold underline decoration-accent decoration-2 underline-offset-4' : 'text-zinc-600 dark:text-zinc-400'}>{date.getUTCDate()}</span>
                      <span className="sr-only">{holiday ? `${full.format(date)}, ${holiday}` : full.format(date)}</span>
                    </p>
                    {holiday && <p aria-hidden title={holiday} className="mb-0.5 break-words px-0.5 text-[0.6875rem] font-medium leading-4">{holiday}</p>}
                    {day.off.map((row) => (
                      <p key={row.person.id} className="mb-0.5 flex items-center gap-0.5 rounded bg-zinc-200 px-0.5 text-[0.6875rem] leading-4 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                        <span aria-hidden className="font-semibold">{initials.get(row.person.id)}</span>
                        <X size={12} {...icon} />
                        <span className="sr-only">{name(row)}: {t('unavailable')}</span>
                      </p>
                    ))}
                    {day.shifts.map(({ row, shift }) => {
                      const hours = `${short(shift.startsAt)}–${short(shift.endsAt)}`;
                      if (names) {
                        // The hours stay for screen readers, and as a tooltip when the shift sits in its time slot.
                        const label = row.mine ? t('you') : row.person.firstName;
                        const content = <><span aria-hidden={row.mine ? undefined : true} className="block break-words">{label}</span><span className="sr-only">{row.mine ? '' : `${name(row)} `}{hours}</span></>;
                        const tip = display === 'names_in_slots' ? hours : undefined;
                        if (!row.mine) return <p key={shift.id} style={personStripe(row.person.color)} title={tip} className="mb-0.5 rounded bg-zinc-200 px-0.5 text-[0.6875rem] leading-4 dark:bg-zinc-800">{content}</p>;
                        const own = 'mb-0.5 block rounded bg-accent px-0.5 text-center text-[0.6875rem] font-medium leading-4 text-[var(--on-accent)]';
                        return <ShiftDetails key={shift.id} shift={shift} offerable={offerable.has(shift.id)} offer={offers[shift.id]} locale={locale} timeZone={timeZone} day={day.date} style={personStripe(row.person.color)} className={`${own} flex items-center justify-center`}>{content}</ShiftDetails>;
                      }
                      if (!row.mine) {
                        return (
                          <p key={shift.id} style={personStripe(row.person.color)} className="mb-0.5 flex flex-wrap gap-x-1 rounded bg-zinc-200 px-0.5 text-[0.6875rem] leading-4 dark:bg-zinc-800">
                            <span aria-hidden className="font-semibold">{initials.get(row.person.id)}</span>
                            <span className="sr-only">{name(row)}</span>
                            <span className="break-words font-mono tabular-nums">{hours}</span>
                          </p>
                        );
                      }
                      const chip = 'mb-0.5 block break-words rounded bg-accent px-0.5 text-center font-mono text-[0.6875rem] font-medium leading-4 tabular-nums text-[var(--on-accent)]';
                      return <ShiftDetails key={shift.id} shift={shift} offerable={offerable.has(shift.id)} offer={offers[shift.id]} locale={locale} timeZone={timeZone} day={day.date} style={personStripe(row.person.color)} className={`${chip} flex items-center justify-center`}>{hours}</ShiftDetails>;
                    })}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </EqualCalendarRows>
  );
}
