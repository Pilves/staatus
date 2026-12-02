import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CaretRight, ListChecks } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { pageRequest } from '@/lib/auth/page-request';
import { listMyTasks } from '@/modules/tasks/server/my-tasks';

/**
 * The employee home's one Tasks line (§3d.7): what is left for today — overdue,
 * due today and the shared tasks of today's shift — linking to My tasks. Nothing
 * at all while Tasks is off for the business or unavailable here, when nothing
 * is due, or when the read fails: the home never waits on Tasks to show shifts.
 */
export async function TasksHomeLine() {
  const read = await listMyTasks(await pageRequest()).catch(() => null);
  if (!read || 'error' in read) return null;
  const count = read.groups.overdue.length + read.groups.this_shift.length + read.groups.later_today.length + read.shared.length;
  if (count === 0) return null;
  const t = await getTranslations('EmployeeTasks');
  return (
    <p className="mb-6">
      <Link
        href="/employee/tasks"
        className="flex min-h-11 touch-manipulation items-center gap-2 rounded-md text-base font-medium [-webkit-tap-highlight-color:transparent] hover:underline hover:decoration-accent hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
      >
        <ListChecks size={22} {...icon} />
        <span className="tabular-nums">{t('homeLine', { count })}</span>
        <CaretRight size={16} className="ml-auto text-zinc-600 dark:text-zinc-400" {...icon} />
      </Link>
    </p>
  );
}
