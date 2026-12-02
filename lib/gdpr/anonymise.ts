import { and, eq, sql, type AnyColumn } from 'drizzle-orm';
import { employee, employeeHoursAllowance, leaveRequest, shift, shiftSwapRequest, task, taskAttachment, taskChecklistItem, taskEvent, taskProject, taskRecurrence, taskSection, timeEntry, timeEntryCorrection } from '../../db/schema';
import { anonymiseAttendance } from '../../modules/attendance/server/gdpr';
import { anonymiseTasks } from '../../modules/tasks/server/gdpr';
import { anonymiseEmployee, ERASED } from './requests';
import { enqueueCalendarAccess } from '../jobs/calendar-access';
import { revokeGrantsOfUser } from '../auth/agent-token';
import type { Tx } from '../../db/tx';

/**
 * Everything the platform holds about one employee, made unidentifiable in one
 * transaction (the project documentation §2.5, T&A design §2 "GDPR").
 *
 * Erasure is a legal obligation of the platform, not a favour one module does
 * another: it has to reach every module that ever stored the subject's data,
 * and a module that forgot to register would be a breach nobody notices. So the
 * fan-out lives here rather than inside `modules/scheduling/` — scheduling must not
 * know that attendance exists, and attendance must not know that scheduling
 * does. A new module adds one line to this function and nothing else.
 *
 * Every caller — subject fulfilment and the retention sweep — goes through this
 * one function, so the two can never drift apart. The caller owns the
 * transaction and the tenant context; erasure is all-or-nothing.
 */
export async function anonymiseSubject(tx: Tx, businessId: string, employeeId: string) {
  // Read before the modules overwrite it: the name is what finds the notes
  // other people wrote about the subject.
  const [named] = await tx.select({ firstName: employee.firstName, lastName: employee.lastName })
    .from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));

  // Also before: the job has to carry the address and the calendars to revoke
  // reader access on, and erasure wipes the one and unlinks the other.
  await enqueueCalendarAccess(tx, businessId, employeeId);
  // Push subscriptions are device tokens, not business records, so
  // they are deleted — and before the login link they are found through goes.
  await tx.execute(sql`
    delete from scheduling.push_subscription s using public.employee e
    where e.id = ${employeeId} and e.business_id = ${businessId}
      and s.business_id = e.business_id and s.user_id = e.user_id
  `);
  // Calendar feed links are access tokens too (ADR 0031): a working link would
  // keep publishing the erased person's shifts to whoever holds it.
  await tx.execute(sql`delete from scheduling.calendar_feed where business_id = ${businessId} and employee_id = ${employeeId}`);
  // A join request from their address (ADR 0060) is a request, not a record to
  // retain, and it is found by the address erasure is about to wipe.
  await tx.execute(sql`
    delete from public.join_request r using public.employee e
    where e.id = ${employeeId} and e.business_id = ${businessId}
      and r.business_id = e.business_id and r.email = lower(trim(e.email))
  `);
  // AI apps the person connected act as them (ADR 0069): revoked, and found
  // through the login link before erasure severs it.
  const [linked] = await tx.select({ userId: employee.userId }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));
  if (linked?.userId) await revokeGrantsOfUser(tx, businessId, linked.userId);
  // Also before: comments are found through the login link that erasure severs.
  await anonymiseTasks(tx, businessId, employeeId);
  await anonymiseEmployee(tx, businessId, employeeId);
  await anonymiseAttendance(tx, businessId, employeeId);
  if (named) await scrubNameFromNotes(tx, businessId, named.firstName, named.lastName);
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The modules above wipe free text on records the subject is a party to. A note
 * on a record between two other people can still name them ("Mari Tamm asked
 * me to post this"), so the full name is replaced with the sentinel in every
 * free-text column erasure already covers, across the tenant.
 *
 * Only the name goes, not the note: the rest is a colleague's own words on
 * their own record, and nothing else in it is known to be about the subject.
 * Only the FULL name matches, as whole words and case-insensitively — a first
 * or last name alone is shared by other people ("Mari" is common), so matching
 * it would erase colleagues' names from their own records. The cost is a note
 * that names the subject by first name only survives; that is recorded as a
 * known limit rather than traded for destroying other people's data.
 */
async function scrubNameFromNotes(tx: Tx, businessId: string, firstName: string, lastName: string) {
  const first = firstName.trim();
  const last = lastName.trim();
  // Already erased (a retry) or nothing distinctive to look for.
  if (!first || !last || first === ERASED || last === ERASED) return;

  // Postgres ARE: \m and \M are word boundaries.
  const pattern = `\\m${escapeRegex(first)}\\s+${escapeRegex(last)}\\M`;
  const scrub = (column: AnyColumn) =>
    sql`regexp_replace(${column}, ${pattern}, ${ERASED}, 'gi')`;
  const names = (column: AnyColumn) =>
    sql`${column} ~* ${pattern}`;

  await tx.update(leaveRequest).set({ note: scrub(leaveRequest.note) })
    .where(and(eq(leaveRequest.businessId, businessId), names(leaveRequest.note)));
  await tx.update(shiftSwapRequest).set({ note: scrub(shiftSwapRequest.note) })
    .where(and(eq(shiftSwapRequest.businessId, businessId), names(shiftSwapRequest.note)));
  await tx.update(timeEntry).set({ note: scrub(timeEntry.note) })
    .where(and(eq(timeEntry.businessId, businessId), names(timeEntry.note)));
  await tx.update(employeeHoursAllowance).set({ reason: sql`left(${scrub(employeeHoursAllowance.reason)}, 500)` })
    .where(and(eq(employeeHoursAllowance.businessId, businessId), names(employeeHoursAllowance.reason)));
  await tx.update(timeEntryCorrection).set({ reason: scrub(timeEntryCorrection.reason) })
    .where(and(eq(timeEntryCorrection.businessId, businessId), names(timeEntryCorrection.reason)));
  // A note on a colleague's shift, in every version: a note is no
  // shift change (§3.1). An undo step holds the note it would put back, so a
  // step naming the subject goes whole, as their own steps do.
  await tx.update(shift).set({ note: sql`left(${scrub(shift.note)}, 500)` })
    .where(and(eq(shift.businessId, businessId), names(shift.note)));
  await tx.execute(sql`delete from scheduling.calendar_history h where h.business_id = ${businessId}
    and exists (select 1 from jsonb_array_elements(h.steps) step
      where step->'before'->>'note' ~* ${pattern} or step->'after'->>'note' ~* ${pattern})`);

  // Tasks (§3d.6). The sentinel can be longer than the name it replaces, so a
  // capped column is cut back to its CHECK's limit rather than fail the erasure.
  await tx.update(taskProject).set({ name: sql`left(${scrub(taskProject.name)}, 120)` })
    .where(and(eq(taskProject.businessId, businessId), names(taskProject.name)));
  await tx.update(taskSection).set({ name: sql`left(${scrub(taskSection.name)}, 80)` })
    .where(and(eq(taskSection.businessId, businessId), names(taskSection.name)));
  // Recurrences before tasks: generation share-locks the recurrences it copies
  // (`generateOccurrences`), so a task generated meanwhile either copies the
  // scrubbed text or is committed before the task updates below look for it.
  await tx.update(taskRecurrence).set({ title: sql`left(${scrub(taskRecurrence.title)}, 200)` })
    .where(and(eq(taskRecurrence.businessId, businessId), names(taskRecurrence.title)));
  await tx.update(taskRecurrence).set({ notes: sql`left(${scrub(taskRecurrence.notes)}, 5000)` })
    .where(and(eq(taskRecurrence.businessId, businessId), names(taskRecurrence.notes)));
  // Each item becomes a checklist item's text (≤ 200) when the scan generates
  // a task, so an item naming them is scrubbed and capped; the others and the
  // order stay as they are.
  await tx.update(taskRecurrence).set({
    checklist: sql`(
      select jsonb_agg(case when jsonb_typeof(item.value) = 'string' and item.value #>> '{}' ~* ${pattern}
        then to_jsonb(left(regexp_replace(item.value #>> '{}', ${pattern}, ${ERASED}, 'gi'), 200))
        else item.value end order by item.position)
      from jsonb_array_elements(${taskRecurrence.checklist}) with ordinality as item(value, position)
    )`,
  }).where(and(
    eq(taskRecurrence.businessId, businessId),
    sql`exists (select 1 from jsonb_array_elements_text(${taskRecurrence.checklist}) as item(value) where item.value ~* ${pattern})`,
  ));
  await tx.update(task).set({ title: sql`left(${scrub(task.title)}, 200)` })
    .where(and(eq(task.businessId, businessId), names(task.title)));
  await tx.update(task).set({ notes: sql`left(${scrub(task.notes)}, 5000)` })
    .where(and(eq(task.businessId, businessId), names(task.notes)));
  await tx.update(taskChecklistItem).set({ text: sql`left(${scrub(taskChecklistItem.text)}, 200)` })
    .where(and(eq(taskChecklistItem.businessId, businessId), names(taskChecklistItem.text)));
  await tx.update(taskEvent).set({ body: sql`left(${scrub(taskEvent.body)}, 2000)` })
    .where(and(eq(taskEvent.businessId, businessId), names(taskEvent.body)));
  // A colleague's file named after them ("Mari Tamm sick note.pdf"), removed ones included.
  await tx.update(taskAttachment).set({ name: sql`left(${scrub(taskAttachment.name)}, 120)` })
    .where(and(eq(taskAttachment.businessId, businessId), names(taskAttachment.name)));
}
