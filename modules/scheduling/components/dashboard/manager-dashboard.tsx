import type { ReactNode } from 'react';
import Link from 'next/link';
import { LoadError } from '@/components/kit/load-error';
import { getTranslations } from 'next-intl/server';
import styles from './overview.module.css';
import { RequestsAndHours } from './requests-and-hours';
import { VenueSelector } from './venue-selector';
import { CoverageCalendar, CoverageDay } from './coverage-calendar';
import { DayTasks } from './day-tasks';
import type { ManagerDashboard as Dashboard } from '@/modules/scheduling/server/dashboard';
import type { CoverageCalendar as Calendar } from '@/modules/scheduling/server/coverage-calendar';
import type { CalendarView } from '@/modules/scheduling/server/coverage-view';

/**
 * Overview (the project documentation §3.9): the coverage calendar, and
 * beside it one panel — the selected day's grouped openings and inline filling.
 * General requests, live attendance and hours remain accessible in a separate
 * header disclosure. Gaps are the calendar's red days, so they are not listed
 * twice.
 *
 * Zero renders nothing (P4): an empty block has no heading, and a day with
 * nothing to decide is one sentence.
 *
 * Every status carries a word beside its icon (the project documentation §4.3): colour is never what
 * makes a shift open.
 */

const mutedClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';

export async function ManagerDashboard({ dashboard, calendar, view, date, venues, notice, home = false, canAddLocation = false }: {
  dashboard: Dashboard;
  /** Shown under the heading, above the calendar: the owner's calendar card. */
  notice?: ReactNode;
  canAddLocation?: boolean;
  home?: boolean;
  /** Null when the calendar read failed: the panel's queue still renders. */
  calendar: Calendar | null;
  view: CalendarView;
  date: string;
  venues: string[] | null;
}) {
  const t = await getTranslations('ManagerDashboard');
  const c = await getTranslations('CoverageCalendar');
  const day = await getTranslations('ManagerDay');
  const { locations } = dashboard;

  return (
    <div className={styles.overview}>
      <header className="mb-3 grid min-h-11 items-center gap-x-5 gap-y-1 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="text-xl font-medium text-balance">{t('title')}</h1>
          {locations.length > 0 && <VenueSelector locations={locations} venues={venues} view={view} date={date} home={home} label={c('chooseVenue')} allLabel={c('allVenuesCount', { count: locations.length })} />}
        </div>
        <div className="justify-self-start lg:justify-self-end">
          <RequestsAndHours dashboard={dashboard} home={home} />
        </div>
      </header>
      {notice}

      {locations.length === 0 ? <div className="mt-6"><p className={mutedClass}>{t('noLocations')}</p>{canAddLocation && <Link href="/owner/setup?add=location" className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{t('addLocation')}</Link>}</div> : (
        <div className={`${styles.body} grid items-start gap-x-5 gap-y-8 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]`}>
          {calendar
            ? <CoverageCalendar calendar={calendar} view={view} date={date} venues={venues} home={home} />
            : <LoadError message={c('loadError')} reload={t('reload')} path={home ? '/manager?home=1' : '/manager'} />}
          <aside key={`${date}|${venues?.join(',') ?? 'all'}`} tabIndex={0} aria-label={day('detailsLabel')} className={`${styles.details} min-w-0 border-t border-zinc-200 pt-4 lg:border-t-0 lg:border-l lg:pl-5 lg:pt-0 focus-visible:outline-2 focus-visible:outline-accent dark:border-zinc-800`}>
            {calendar && <CoverageDay calendar={calendar} date={date} venues={venues} />}
            <DayTasks date={date} venues={venues} home={home} />
          </aside>
        </div>
      )}
    </div>
  );
}
