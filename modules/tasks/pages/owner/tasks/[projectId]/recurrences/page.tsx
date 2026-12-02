import styles from '@/modules/tasks/components/motion.module.css';
import { CheckCircle, Circle, Minus } from '@phosphor-icons/react/dist/ssr';
import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { LoadError } from '@/components/kit/load-error';
import { formatDay } from '@/lib/i18n/dates';
import { pageRead } from '@/lib/http/page-read';
import { addDays, weekdayName } from '@/modules/tasks/components/recurrence-days';
import { NewRecurrence, RecurrenceActions } from '@/modules/tasks/components/recurrences';
import { listAssignees } from '@/modules/tasks/server/assignees';
import { listRecurrences, type RecurrenceView } from '@/modules/tasks/server/recurrences';

export async function generateMetadata() {
  const t = await getTranslations('OwnerTaskRecurrences');
  return { title: t('pageTitle') };
}

const muted = 'text-zinc-600 dark:text-zinc-400';

/**
 * A project's recurring tasks (§3d.7, reached from the project's `⋯`): one
 * create form, then each recurrence with the tasks it created for the next
 * seven days, so a new one visibly fills its week.
 */
export default async function OwnerTaskRecurrencesPage({ params }: { params: Promise<{ projectId: string }> }) {
  const t = await getTranslations('OwnerTaskRecurrences');
  const locale = await getLocale();
  const request = await pageRequest();
  const { projectId } = await params;
  const [listRead, peopleRead] = await Promise.allSettled([listRecurrences(request, projectId), listAssignees(request, projectId)]);
  const read = pageRead(listRead, { moduleId: 'tasks' });
  if ('denied' in read) return <AccessDenied />;
  if (!('ok' in read)) {
    return (
      <main className={styles.surface}>
        <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
        <LoadError message={t('loadError')} reload={t('reload')} path={`/owner/tasks/${projectId}/recurrences`} />
      </main>
    );
  }
  const { project, sections, recurrences, today } = read.ok;
  // Without the people list a recurrence can still be added, unassigned.
  const peopleUnavailable = peopleRead.status !== 'fulfilled' || 'error' in peopleRead.value;
  const people = !peopleUnavailable && peopleRead.status === 'fulfilled' && !('error' in peopleRead.value) ? peopleRead.value.assignees : [];
  const editable = project.locationId !== null && !project.archived;
  const week = Array.from({ length: 7 }, (_, offset) => addDays(today, offset));

  const schedule = (recurrence: RecurrenceView) => {
    const { weekdays } = recurrence;
    if (weekdays.length === 7) return t('everyDay');
    if (weekdays.join() === '1,2,3,4,5') return t('weekdaysOnly');
    return weekdays.map((weekday) => weekdayName(locale, weekday, 'short')).join(', ');
  };
  const facts = (recurrence: RecurrenceView) => [
    schedule(recurrence),
    recurrence.dueTime ? t('dueBy', { time: recurrence.dueTime }) : null,
    t('inSection', { section: recurrence.sectionName }),
    recurrence.assigneeName ?? t('unassigned'),
    recurrence.checklist.length > 0 ? t('checklistCount', { count: recurrence.checklist.length }) : null,
    recurrence.startsOn > today ? t('startsFrom', { date: formatDay(locale, recurrence.startsOn) }) : null,
    recurrence.endsOn ? t('endsOnDate', { date: formatDay(locale, recurrence.endsOn) }) : null,
  ].filter((fact): fact is string => fact !== null);

  return (
    <main className={styles.surface}>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <p className={`mt-2 text-base font-medium ${muted}`}>
        {project.locationName ? t('projectAt', { project: project.name, location: project.locationName }) : project.name}
      </p>
      <p className={`mt-3 max-w-prose text-base leading-7 ${muted}`}>{t('description')}</p>

      {project.locationId === null && <p role="note" className="mt-8 max-w-prose text-base leading-7">{t('businessWide')}</p>}
      {project.locationId !== null && project.archived && <p role="note" className="mt-8 max-w-prose text-base leading-7">{t('archived')}</p>}

      {editable && (
        <section aria-labelledby="recurrence-new" className="mt-10">
          <h2 id="recurrence-new" className="text-xl font-medium">{t('newTitle')}</h2>
          {peopleUnavailable && <LoadError message={t('peopleLoadError')} reload={t('reload')} path={`/owner/tasks/${projectId}/recurrences`} />}
          <div className="mt-6">
            <NewRecurrence projectId={project.id} sections={sections} people={people} today={today} />
          </div>
        </section>
      )}

      {project.locationId !== null && (
        <section aria-labelledby="recurrence-list" className="mt-12">
          <h2 id="recurrence-list" className="text-xl font-medium">{t('listTitle')}</h2>
          {recurrences.length === 0 ? <p className={`mt-3 text-sm leading-6 ${muted}`}>{t('none')}</p> : (
            <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
              {recurrences.map((recurrence) => (
                <li key={recurrence.id} data-recurrence={recurrence.id} className="py-6">
                  <h3 className="flex flex-wrap items-baseline gap-x-3 text-base font-medium [overflow-wrap:anywhere]">
                    {recurrence.title}
                    {recurrence.paused && <span className={`text-sm font-normal ${muted}`}>{t('pausedTag')}</span>}
                  </h3>
                  <p className={`mt-1 text-sm leading-6 ${muted}`}>{facts(recurrence).join(' · ')}</p>
                  <ol aria-label={t('weekLabel')} className="mt-4 grid max-w-xl grid-cols-7 gap-1">
                    {week.map((day) => {
                      const made = recurrence.upcoming.find((occurrence) => occurrence.occursOn === day);
                      const Mark = !made ? Minus : made.completed ? CheckCircle : Circle;
                      const label = weekdayName(locale, new Date(`${day}T00:00:00Z`).getUTCDay() || 7, 'short');
                      const state = !made ? 'dayNone' : made.completed ? 'dayDone' : 'dayCreated';
                      return (
                        <li key={day} data-day={day} data-state={state}
                          className={`flex flex-col items-center gap-1 rounded-md border px-1 py-2 ${made ? 'border-zinc-500' : `border-dashed border-zinc-300 dark:border-zinc-700 ${muted}`}`}>
                          <span className="text-xs">{label}</span>
                          <span className="text-sm tabular-nums">{Number(day.slice(8))}</span>
                          <Mark size={16} {...icon} />
                          <span className="sr-only">{t(state)}</span>
                        </li>
                      );
                    })}
                  </ol>
                  {editable && (
                    <RecurrenceActions projectId={project.id} sections={sections} people={people} today={today} recurrence={recurrence} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}
