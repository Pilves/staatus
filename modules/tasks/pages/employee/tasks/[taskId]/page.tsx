import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { ArrowLeft, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { LoadError } from '@/components/kit/load-error';
import { pageRequest } from '@/lib/auth/page-request';
import { pageRead } from '@/lib/http/page-read';
import { dayFormat } from '@/lib/i18n/dates';
import { ChecklistItem, CommentBox, CompleteFooter } from '@/modules/tasks/components/employee/task-actions';
import { TaskFeed } from '@/modules/tasks/components/task-panel-feed';
import { getMyTask } from '@/modules/tasks/server/my-tasks';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeTasks');
  return { title: t('taskPageTitle') };
}

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center gap-1.5 rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * One of the employee's tasks (§3d.7): what it is and where, its notes,
 * checklist, activity and a comment box, with Mark complete or Reopen in a
 * sticky footer. Read on the server; every write reads the page again.
 */
export default async function EmployeeTaskPage({ params }: { params: Promise<{ taskId: string }> }) {
  const t = await getTranslations('EmployeeTasks');
  const locale = await getLocale();
  const { taskId } = await params;
  const read = pageRead((await Promise.allSettled([getMyTask(await pageRequest(), taskId)]))[0], { moduleId: 'tasks' });
  if ('denied' in read) return <AccessDenied />;
  const back = <Link href="/employee/tasks" className={linkClass}><ArrowLeft size={16} {...icon} />{t('back')}</Link>;
  if (!('ok' in read)) {
    return (
      <main>
        {back}
        <LoadError message={t('loadError')} reload={t('reload')} path={`/employee/tasks/${taskId}`} />
      </main>
    );
  }

  const { task, checklist, events, timeZone } = read.ok;
  const completed = task.completedAt !== null;
  const day = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const due = task.dueOn && `${day.format(new Date(`${task.dueOn}T00:00:00Z`))}${task.dueTime ? ` ${task.dueTime}` : ''}`;
  const done = checklist.filter((item) => item.doneAt !== null).length;

  return (
    <main>
      {back}
      <h1 className="mt-4 text-3xl font-medium text-balance [overflow-wrap:anywhere]">{task.title}</h1>
      <p className="mt-2 flex flex-wrap gap-x-3 text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
        {completed && <span className="font-medium text-zinc-950 dark:text-zinc-50">{t('doneStatus')}</span>}
        {!completed && task.overdue && (
          <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-300"><WarningCircle size={14} {...icon} />{t('overdue')}</span>
        )}
        {due && <span>{due}</span>}
        {task.shared && <span className="font-medium text-zinc-950 dark:text-zinc-50">{t('shared')}</span>}
        <span className="[overflow-wrap:anywhere]">{[task.projectName, task.locationName, task.sectionName].filter(Boolean).join(' · ')}</span>
      </p>

      {task.notes && (
        <section aria-labelledby="task-notes" className="mt-8">
          <h2 id="task-notes" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{t('notes')}</h2>
          <p className="mt-2 max-w-prose text-base leading-7 whitespace-pre-line [overflow-wrap:anywhere]">{task.notes}</p>
        </section>
      )}

      {checklist.length > 0 && (
        <section aria-labelledby="task-checklist" className="mt-8">
          <h2 id="task-checklist" className="text-sm font-medium text-zinc-600 tabular-nums dark:text-zinc-400">
            {t('checklist')} <span>{done}/{checklist.length}</span>
          </h2>
          <ul className="mt-2">
            {checklist.map((item) => <ChecklistItem key={item.id} id={item.id} text={item.text} done={item.doneAt !== null} />)}
          </ul>
        </section>
      )}

      <section aria-labelledby="task-activity" className="mt-8">
        <h2 id="task-activity" className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{t('activity')}</h2>
        <TaskFeed events={events} timeZone={timeZone} />
        <CommentBox taskId={task.id} />
      </section>

      <CompleteFooter taskId={task.id} completed={completed} />
    </main>
  );
}
