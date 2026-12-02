import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { ListChecks, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { EmptyState } from '@/components/employee/empty-state';
import { icon } from '@/components/icon';
import { LargeTitle } from '@/components/kit/native/large-title';
import { LoadError } from '@/components/kit/load-error';
import { pageRequest } from '@/lib/auth/page-request';
import { pageRead } from '@/lib/http/page-read';
import { dayFormat } from '@/lib/i18n/dates';
import { CompleteCircle } from '@/modules/tasks/components/employee/complete-circle';
import { listMyTasks } from '@/modules/tasks/server/my-tasks';
import type { MyTaskView } from '@/modules/tasks/server/views';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeTasks');
  return { title: t('pageTitle') };
}

const groupOrder = ['overdue', 'this_shift', 'shared', 'later_today', 'upcoming', 'no_date', 'done'] as const;

/**
 * The employee's own tasks, phone first (§3d.7): the shift line, then Overdue,
 * This shift, the shared tasks of the shift, Later today, Upcoming, No date and
 * Done today. A row completes in one tap from its circle and opens the task
 * from its title. No board, no creation, no dragging.
 */
export default async function EmployeeTasksPage() {
  const t = await getTranslations('EmployeeTasks');
  const locale = await getLocale();
  const read = pageRead((await Promise.allSettled([listMyTasks(await pageRequest())]))[0], { moduleId: 'tasks' });
  if ('denied' in read) return <AccessDenied />;
  if (!('ok' in read)) {
    return (
      <main>
        <LargeTitle title={t('title')} />
        <LoadError message={t('loadError')} reload={t('reload')} path="/employee/tasks" />
      </main>
    );
  }

  const { shift, groups, shared, completedToday } = read.ok;
  const lists: Record<(typeof groupOrder)[number], MyTaskView[]> = { ...groups, shared, done: completedToday };
  const day = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const date = (dueOn: string) => day.format(new Date(`${dueOn}T00:00:00Z`));

  const row = (task: MyTaskView, done: boolean) => (
    <li key={task.id} className="group/row flex min-h-14 flex-wrap items-center gap-x-3 py-1.5">
      <CompleteCircle taskId={task.id} title={task.title} completed={done} />
      <Link
        href={`/employee/tasks/${task.id}`}
        className="min-w-0 flex-1 touch-manipulation rounded-sm py-2 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className={`block text-base font-medium [overflow-wrap:anywhere] group-has-[[aria-pressed=true]]/row:text-zinc-600 group-has-[[aria-pressed=true]]/row:line-through dark:group-has-[[aria-pressed=true]]/row:text-zinc-400 ${done ? '' : 'hover:underline hover:decoration-accent hover:underline-offset-4'}`}>
          {task.title}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
          {!done && task.overdue && (
            <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-300">
              <WarningCircle size={14} {...icon} />{t('overdue')}{task.dueOn && ` · ${date(task.dueOn)}`}{task.dueTime && ` ${task.dueTime}`}
            </span>
          )}
          {!done && !task.overdue && task.dueOn !== null && task.dueOn !== read.ok.today && <span>{date(task.dueOn)}{task.dueTime && ` ${task.dueTime}`}</span>}
          {!done && !task.overdue && task.dueOn === read.ok.today && task.dueTime && <span>{t('dueAt', { time: task.dueTime })}</span>}
          {task.shared && <span className="font-medium text-zinc-950 dark:text-zinc-50">{t('shared')}</span>}
          <span className="[overflow-wrap:anywhere]">{task.locationName ? `${task.projectName} · ${task.locationName}` : task.projectName}</span>
          {task.checklistTotal > 0 && <span>{t('checklistProgress', { done: task.checklistDone, total: task.checklistTotal })}</span>}
        </span>
      </Link>
    </li>
  );

  const empty = groupOrder.every((key) => lists[key].length === 0);

  return (
    <main>
      <LargeTitle title={t('title')} />
      {shift && (
        <p className="-mt-3 mb-6 border-l-2 border-accent pl-3 text-base tabular-nums">
          {t('onShift', { start: shift.start, end: shift.end, location: shift.locationName })}
        </p>
      )}
      {empty
        ? <EmptyState icon={<ListChecks {...icon} />} text={t('empty')} />
        : (
          <div className="space-y-8">
            {groupOrder.filter((key) => lists[key].length > 0).map((key) => (
              <section key={key} aria-labelledby={`tasks-${key}`}>
                <h2 id={`tasks-${key}`} className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{t(`groups.${key}`)}</h2>
                <ul className="mt-1 divide-y divide-zinc-300 dark:divide-zinc-700">
                  {lists[key].map((task) => row(task, key === 'done'))}
                </ul>
              </section>
            ))}
          </div>
        )}
    </main>
  );
}
