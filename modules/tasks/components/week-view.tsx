'use client';

import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { dayFormat, formatDateRange } from '@/lib/i18n/dates';
import type { DayShifts } from '../server/shifts';
import type { Section } from './board-state';
import { TaskCard } from './task-views';
import { addDays, inLane } from './week-state';
import { useWorkspace } from './workspace-context';

// The Week plan (§3d.7): the No date lane, then Monday to Sunday,
// each day headed by who works at the location with their times (published
// shifts, `getProjectBoard({ week })`), its tasks grouped by section. Dropping
// a card in another day's section, or Move to in its `⋯` (WP22), moves it
// there and sets that due date.

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const scrollbars = '[scrollbar-width:thin] [scrollbar-color:var(--color-zinc-300)_transparent] dark:[scrollbar-color:var(--color-zinc-700)_transparent]';
const navLink = `inline-flex h-9 min-w-9 items-center justify-center rounded-md px-2 text-sm text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-50 ${focusRing}`;

/** Intl range spacing differs between server and browser ICU versions. */
export function normalizeWeekRange(value: string) {
  return value.replace(/\s/gu, ' ');
}

/** Labels a lane: its weekday and date, or "No date". */
export function useLaneLabel() {
  const t = useTranslations('OwnerTasks');
  const day = dayFormat(useLocale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (lane: string | null) => (lane ? day.format(new Date(`${lane}T00:00:00Z`)) : t('weekNoDate'));
}

/** One section within one lane: the drop zone for that section and date. */
function WeekCell({ section, lane, children }: { section: Section; lane: string | null; children: ReactNode }) {
  const { drag, dropAt } = useWorkspace();
  const line = dropAt?.sectionId === section.id && dropAt.day === lane ? dropAt.y : null;
  return (
    <ul
      onDragOver={(event) => drag.over(section.id, event, lane)}
      onDragLeave={(event) => drag.leave(section.id, event, lane)}
      onDrop={(event) => drag.drop(section.id, event, lane)}
      data-drop-section={section.id}
      data-drop-day={lane ?? 'none'}
      className="relative flex min-h-10 flex-col gap-2 px-px pt-1 pb-2"
    >
      {children}
      {line !== null && <li aria-hidden className="pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-accent" style={{ top: line - 1 }} />}
    </ul>
  );
}

export function WeekView({ lanes, shifts, today, weekHref }: {
  lanes: (string | null)[];
  /** The week's shifts at the location; null until read, empty without a location or Scheduling. */
  shifts: DayShifts[] | null;
  today: string;
  /** The page for the week around a date; null for this week. */
  weekHref: (day: string | null) => string;
}) {
  const t = useTranslations('OwnerTasks');
  const locale = useLocale();
  const { sections, shown, keyOf } = useWorkspace();
  const prefix = useId();
  const label = useLaneLabel();
  const days = lanes.map((day) => ({ day, label: label(day) }));
  const monday = lanes[1]!;
  const sunday = lanes[7]!;
  const working = new Map((shifts ?? []).map((day) => [day.date, day.people]));
  const thisWeek = today >= monday && today <= sunday;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <nav aria-label={t('weekNav')} className="flex flex-none items-center gap-1 pb-2">
        <Link href={weekHref(addDays(monday, -7))} scroll={false} className={navLink}>
          <CaretLeft size={18} {...icon} /><span className="sr-only">{t('weekPrevious')}</span>
        </Link>
        <Link href={weekHref(addDays(monday, 7))} scroll={false} className={navLink}>
          <CaretRight size={18} {...icon} /><span className="sr-only">{t('weekNext')}</span>
        </Link>
        <span className="px-1 text-sm font-medium tabular-nums">{normalizeWeekRange(formatDateRange(locale, monday, sunday))}</span>
        {!thisWeek && <Link href={weekHref(null)} scroll={false} className={navLink}>{t('weekThis')}</Link>}
      </nav>
      <div className={`flex min-h-0 flex-1 snap-x gap-3 overflow-x-auto overflow-y-hidden pb-1 ${scrollbars}`}>
        {lanes.map((lane) => {
          const headingId = `${prefix}-${lane ?? 'none'}`;
          const people = lane ? working.get(lane) : undefined;
          const isToday = lane === today;
          return (
            <section key={lane ?? 'none'} aria-labelledby={headingId} className="flex min-h-0 w-48 min-w-48 flex-1 snap-start flex-col">
              <div className={`flex-none rounded-md px-1.5 py-1.5 ${isToday ? 'bg-zinc-100 dark:bg-zinc-900' : ''}`}>
                <h2 id={headingId} aria-current={isToday ? 'date' : undefined} className="text-sm font-medium">
                  {label(lane)}{isToday && <span className="font-normal text-zinc-600 dark:text-zinc-400"> · {t('today')}</span>}
                </h2>
                {people && (people.length === 0
                  ? <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{t('weekNobody')}</p>
                  : (
                    <ul aria-label={t('weekOnShift')} className="mt-1 space-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                      {people.map((person) => (
                        <li key={`${person.employeeId}-${person.start}`} className="flex justify-between gap-2">
                          <span className="min-w-0 truncate">{person.name}</span>
                          <span className="flex-none tabular-nums">{person.start}–{person.end}</span>
                        </li>
                      ))}
                    </ul>
                  ))}
              </div>
              <div className={`min-h-0 flex-1 overflow-y-auto pb-6 ${scrollbars}`}>
                {sections.map((section) => (
                  <div key={section.id}>
                    <h3 className="truncate px-1 pt-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">{section.name}</h3>
                    <WeekCell section={section} lane={lane}>
                      {shown(section.id).filter((task) => inLane(task, lane)).map((task) => <TaskCard key={keyOf(task.id)} task={task} days={days} />)}
                    </WeekCell>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
