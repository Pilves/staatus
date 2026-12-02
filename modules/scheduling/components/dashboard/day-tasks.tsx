import Link from 'next/link';
import { pageRequest } from '@/lib/auth/page-request';
import { getTranslations } from 'next-intl/server';
import { Check, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { LoadError } from '@/components/kit/load-error';
import { pageRead } from '@/lib/http/page-read';
import { getOverviewTasks } from '@/modules/tasks/server/overview-read';

/**
 * The selected day's tasks per venue, with each section's progress
 * ("Opening 6/8 · 1 overdue", tasks.md §3d.7 "Manager Overview"), read through
 * Tasks' own interface. Like `ClockedIn`, it renders nothing at all while the
 * business has no Tasks access, and nothing when no task is due that day (P4).
 * Completed tasks count in the progress; only open ones are listed.
 */
export async function DayTasks({ date, venues, home = false }: { date: string; venues: string[] | null; home?: boolean }) {
  const t = await getTranslations('OverviewTasks');
  const request = await pageRequest();
  const read = pageRead((await Promise.allSettled([getOverviewTasks(request, { date })]))[0]);
  if ('denied' in read || 'unavailable' in read) return null;
  const heading = <h2 id="day-tasks" className="text-lg font-medium">{t('title')}</h2>;
  if ('failed' in read) {
    const d = await getTranslations('ManagerDashboard');
    return <section aria-labelledby="day-tasks" className="mt-8">{heading}<LoadError message={t('loadError')} reload={d('reload')} path={home ? '/manager?home=1' : '/manager'} /></section>;
  }
  if (!read.ok.enabled) return null;
  const shown = venues ? read.ok.venues.filter((venue) => venues.includes(venue.locationId)) : read.ok.venues;
  if (shown.length === 0) return null;
  const all = shown.flatMap((venue) => venue.sections);
  const count = (key: 'total' | 'done' | 'overdue') => all.reduce((sum, section) => sum + section[key], 0);
  const overdue = count('overdue');

  return (
    <section aria-labelledby="day-tasks" className="mt-8">
      {heading}
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {t('progress', { done: count('done'), total: count('total') })}
        {overdue > 0 && <> · {t('overdue', { count: overdue })}</>}
      </p>
      {shown.map((venue) => {
        // A second project at the venue would make two "Opening" rows ambiguous.
        const named = new Set(venue.sections.map((section) => section.projectId)).size > 1;
        return (
          <div key={venue.locationId} className="mt-5 border-t border-zinc-200 pt-3 dark:border-zinc-800">
            <h3 className="text-sm font-medium [overflow-wrap:anywhere]">{venue.locationName}</h3>
            {venue.sections.map((section) => (
              <div key={section.sectionId} className="mt-3">
                <div className="flex items-baseline justify-between gap-2">
                  <h4 className="min-w-0 text-base font-medium [overflow-wrap:anywhere]">
                    {named ? `${section.projectName} · ${section.sectionName}` : section.sectionName}
                  </h4>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    {section.done === section.total && <Check size={14} {...icon} />}
                    <span aria-hidden className="font-mono text-sm tabular-nums">{section.done}/{section.total}</span>
                    <span className="sr-only">{t('progress', { done: section.done, total: section.total })}</span>
                    {section.overdue > 0 && <>
                      <span aria-hidden>·</span>
                      <WarningCircle size={14} {...icon} />
                      {t('overdue', { count: section.overdue })}
                    </>}
                  </span>
                </div>
                {section.open.length > 0 && <ul className="mt-1 divide-y divide-zinc-200 dark:divide-zinc-800">
                  {section.open.map((task) => <li key={task.id}>
                    <Link href={`/owner/tasks/${section.projectId}?task=${task.id}`} className="block rounded-md py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                      <span className="underline decoration-accent underline-offset-4 [overflow-wrap:anywhere]">{task.title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                        {task.dueTime && <><span className="font-mono tabular-nums">{task.dueTime}</span><span aria-hidden>·</span></>}
                        <span className="[overflow-wrap:anywhere]">{task.assigneeName ?? t('unassigned')}</span>
                        {task.overdue && <><span aria-hidden>·</span><span className="inline-flex items-center gap-1 font-medium text-zinc-800 dark:text-zinc-200">
                          <WarningCircle size={13} {...icon} />{t('overdueTask')}
                        </span></>}
                      </span>
                    </Link>
                  </li>)}
                </ul>}
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}
