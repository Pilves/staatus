import { and, eq, sql } from 'drizzle-orm';
import { employee, task, taskAttachment, taskChecklistItem, taskEvent, taskProject, taskRecurrence } from '../../../db/schema/index';
import { ERASED } from '../../../lib/gdpr/requests';
import type { Tx } from '../../../db/tx';

/**
 * Tasks' half of an erasure (the project documentation §3d.6, ADR 0056
 * decision 8). Tasks are work records of the business, so they stay and the
 * person goes: their open tasks and recurrences lose them as assignee, each
 * task with a system change event, and every comment their login wrote keeps
 * its row with the body overwritten. A completed task keeps them as assignee;
 * the employee row it points at is anonymised. Nothing is deleted.
 *
 * Their login also comes off every comment, change and tick it authored here,
 * every task it completed and every project, task and recurrence it created,
 * because names are read live through the login's link: linking the same login
 * to a new record would otherwise put the new name on the old rows, and the
 * new record's export would list the old completions.
 *
 * Every file their login uploaded here, on a task or in a comment, loses its
 * bytes, digest, name and uploader and keeps a tombstone (kind, size, time),
 * so the feed reads "Attachment removed" (§3d.8, ADR 0065). An upload
 * share-locks its uploader's row as a comment does, so it lands before this
 * and is removed here, or waits and is refused.
 *
 * Called through `lib/gdpr/anonymise.ts` BEFORE `anonymiseEmployee`, which
 * unlinks the login that finds the comments. The person's row is locked first,
 * as `anonymiseEmployee` does, so an assignment committed before is undone
 * here; a writer that share-locks the row and checks `erased_at` before it
 * assigns waits for the erasure and then refuses.
 */
export async function anonymiseTasks(tx: Tx, businessId: string, employeeId: string) {
  const [person] = await tx.select({ userId: employee.userId }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)))
    .for('update');
  if (!person) return;

  // One statement, so every unassigned task gets exactly one event. A null
  // actor is the system; `before` is the employee id like any assignee change.
  await tx.execute(sql`
    with unassigned as (
      update tasks.task set assignee_employee_id = null, updated_at = now()
      where business_id = ${businessId} and assignee_employee_id = ${employeeId} and completed_at is null
      returning id
    )
    insert into tasks.task_event (business_id, task_id, kind, field, before, after, actor_user_id)
    select ${businessId}::uuid, id, 'change'::tasks.event_kind, 'assignee'::tasks.event_field,
      to_jsonb(${employeeId}::text), null, null
    from unassigned
  `);

  await tx.update(taskRecurrence).set({ assigneeEmployeeId: null, updatedAt: sql`now()` })
    .where(and(eq(taskRecurrence.businessId, businessId), eq(taskRecurrence.assigneeEmployeeId, employeeId)));

  // Overwritten rather than deleted: the thread keeps its shape and a reply
  // still follows something. Change events carry no free text (§3d.2).
  if (person.userId) {
    await tx.update(taskEvent).set({ body: sql`case when ${taskEvent.kind} = 'comment' then ${ERASED} end`, actorUserId: null })
      .where(and(eq(taskEvent.businessId, businessId), eq(taskEvent.actorUserId, person.userId)));
    await tx.update(taskChecklistItem).set({ doneByUserId: null })
      .where(and(eq(taskChecklistItem.businessId, businessId), eq(taskChecklistItem.doneByUserId, person.userId)));
    await tx.update(taskAttachment).set({
      bytes: null, sha256: null, name: null, uploadedByUserId: null, removedAt: sql`coalesce(${taskAttachment.removedAt}, now())`,
    }).where(and(eq(taskAttachment.businessId, businessId), eq(taskAttachment.uploadedByUserId, person.userId)));
    await tx.update(task).set({ completedByUserId: null })
      .where(and(eq(task.businessId, businessId), eq(task.completedByUserId, person.userId)));
    await tx.update(task).set({ createdByUserId: null })
      .where(and(eq(task.businessId, businessId), eq(task.createdByUserId, person.userId)));
    await tx.update(taskProject).set({ createdByUserId: null })
      .where(and(eq(taskProject.businessId, businessId), eq(taskProject.createdByUserId, person.userId)));
    await tx.update(taskRecurrence).set({ createdByUserId: null })
      .where(and(eq(taskRecurrence.businessId, businessId), eq(taskRecurrence.createdByUserId, person.userId)));
  }
}
