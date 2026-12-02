import { sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import type { Tx } from '@/db/tx';
import { moduleAvailable } from '@/lib/modules/availability';
import { notifyUsers } from '@/lib/notifications/enqueue';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

// Task notifications (§3d.5), enqueued in the caller's transaction through the
// shared door (ADR 0057) and delivered by its queued jobs, never inline. The
// payload names the task by id only: a title is free text that may name a
// colleague, and the delivery log is kept after erasure scrubs task text.

export type TaskEvent = 'task_assigned' | 'task_comment' | 'task_due';

export function eventText(locale: 'en' | 'et', event: TaskEvent, values: { title?: string; count?: number }): string {
  const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'EmployeeNotifications' });
  return event === 'task_due'
    ? t('taskDueText', { event: t(`event_${event}`), count: values.count ?? 0 })
    : t('taskText', { event: t(`event_${event}`), title: values.title ?? '' });
}

/**
 * One notice per task to the person named for it, unless that person's login is
 * the actor's (nobody is told what they did themselves). Only a non-erased person
 * with a linked login receives anything; someone who has left is dropped by
 * `enqueueNotification`. A deployment without Tasks enqueues nothing.
 */
export async function notifyTaskPeople(
  tx: Tx, businessId: string, event: 'task_assigned' | 'task_comment', actorUserId: string | null,
  targets: { taskId: string; employeeId: string }[],
) {
  if (targets.length === 0 || !moduleAvailable('tasks')) return;
  const { rows } = await tx.execute(sql`
    select t.id as task_id, t.title, e.user_id
    from unnest(${sql.param(targets.map((target) => target.taskId))}::uuid[], ${sql.param(targets.map((target) => target.employeeId))}::uuid[])
      as n(task_id, employee_id)
    join tasks.task t on t.id = n.task_id and t.business_id = ${businessId}
    join public.employee e on e.id = n.employee_id and e.business_id = ${businessId}
    where e.user_id is not null and e.erased_at is null
      and e.user_id is distinct from ${actorUserId}::uuid`);
  for (const row of rows as { task_id: string; title: string; user_id: string }[]) {
    await notifyUsers(tx, {
      businessId, event, payload: { taskId: row.task_id }, userIds: [row.user_id],
      text: (locale) => eventText(locale, event, { title: row.title }),
    });
  }
}
