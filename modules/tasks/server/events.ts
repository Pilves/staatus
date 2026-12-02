import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { employee, task, taskEvent, type taskEventField } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { ERASED_NAME, personName } from '@/lib/people/person-name';
import { Refusal } from './core';
import { notifyTaskPeople } from './notify';

// A task's append-only feed (§3d.2 "Task event"). Comments carry a body; a
// change carries its field and, only for assignee, due, section, completed and
// attachment, before/after values: an employee id, `{ dueOn, dueTime }`, a
// section id, a boolean, an attachment id (after when added, before when
// removed), or null for "none". Title, notes and checklist changes record the
// fact and the actor, never the text (`task_event_values_ck`).

export type EventField = (typeof taskEventField.enumValues)[number];
export type Change = { taskId: string; field: EventField; before?: unknown; after?: unknown };

/** The fields a change event names, as a task holds them. */
export type TaskState = {
  title: string;
  notes: string | null;
  assigneeEmployeeId: string | null;
  dueOn: string | null;
  dueTime: string | null;
  sectionId: string;
  completed: boolean;
};

const due = (state: TaskState) => (state.dueOn === null ? null : { dueOn: state.dueOn, dueTime: state.dueTime });

/** One change per changed field (§3d.3 "Batch writes"); unchanged fields record nothing. */
export function changesBetween(taskId: string, before: TaskState, after: TaskState): Change[] {
  const changes: Change[] = [];
  if (before.title !== after.title) changes.push({ taskId, field: 'title' });
  if (before.notes !== after.notes) changes.push({ taskId, field: 'notes' });
  if (before.assigneeEmployeeId !== after.assigneeEmployeeId) {
    changes.push({ taskId, field: 'assignee', before: before.assigneeEmployeeId, after: after.assigneeEmployeeId });
  }
  if (before.dueOn !== after.dueOn || before.dueTime !== after.dueTime) {
    changes.push({ taskId, field: 'due', before: due(before), after: due(after) });
  }
  if (before.sectionId !== after.sectionId) {
    changes.push({ taskId, field: 'section', before: before.sectionId, after: after.sectionId });
  }
  if (before.completed !== after.completed) {
    changes.push({ taskId, field: 'completed', before: before.completed, after: after.completed });
  }
  return changes;
}

// `now` is the transaction's start, the same for every event one write
// appends; the statement clock keeps them in the order they were written.
const feedTime = sql`clock_timestamp()`;

const structured = new Set<EventField>(['assignee', 'due', 'section', 'completed', 'attachment']);

/**
 * Every change event is written here, and every assignment is one — creation
 * with an assignee included — so the `task_assigned` notification (§3d.5)
 * is enqueued from this function alone: an `assignee` change whose
 * `after` is not null and not the actor's own employee.
 */
export async function recordChanges(tx: Tx, businessId: string, actorUserId: string | null, changes: Change[]) {
  if (changes.length === 0) return;
  await tx.insert(taskEvent).values(changes.map((change) => ({
    businessId,
    taskId: change.taskId,
    kind: 'change' as const,
    actorUserId,
    createdAt: feedTime,
    field: change.field,
    before: structured.has(change.field) ? change.before ?? null : null,
    after: structured.has(change.field) ? change.after ?? null : null,
  })));
  // One notice per task assigned, a bulk assignment included (§3d.5).
  await notifyTaskPeople(tx, businessId, 'task_assigned', actorUserId, changes.flatMap((change) =>
    change.field === 'assignee' && typeof change.after === 'string' ? [{ taskId: change.taskId, employeeId: change.after }] : []));
}

export type EventView = {
  id: string;
  kind: 'comment' | 'change';
  field: EventField | null;
  body: string | null;
  before: unknown;
  after: unknown;
  /** Display names for an assignee's, a section's or an attachment's before/after ids; null otherwise or when gone or erased. */
  beforeLabel: string | null;
  afterLabel: string | null;
  actorUserId: string | null;
  /** The actor's employee name here, else a staff login's email; the erased marker for an erased author's comment; null for the system or a stranger. */
  actorName: string | null;
  createdAt: string;
};

/**
 * The author's person record here, share-locked in id order before a comment is
 * written, as `requireAssignable` locks an assignee: the comment then orders
 * before an erasure, which overwrites it (`anonymiseTasks` takes the row `for
 * update`), or after it, and is refused here because the record is erased or
 * no longer linked to the login. An employee names their record; staff are
 * found through their login, and staff with no person record here have none to
 * lock. Read after the lock, in a statement of its own.
 */
/** Capture the linked person before a long operation; revalidate those IDs when writing. */
export async function authorEmployeeIds(tx: Tx, businessId: string, userId: string) {
  return (await tx.select({ id: employee.id }).from(employee)
    .where(and(eq(employee.businessId, businessId), eq(employee.userId, userId)))).map((row) => row.id);
}

export async function lockAuthor(tx: Tx, businessId: string, userId: string, employeeId?: string, expectedIds?: string[]) {
  const ids = expectedIds ?? (employeeId ? [employeeId] : await authorEmployeeIds(tx, businessId, userId));
  if (ids.length === 0) return;
  const named = and(eq(employee.businessId, businessId), sql`${employee.id} = any(${sql.param(ids)}::uuid[])`);
  await tx.select({ id: employee.id }).from(employee).where(named).orderBy(asc(employee.id)).for('share');
  const rows = await tx.select({ userId: employee.userId, erasedAt: employee.erasedAt }).from(employee).where(named);
  if (rows.length !== ids.length || rows.some((row) => row.erasedAt !== null || row.userId !== userId)) throw new Refusal('forbidden');
}

/**
 * Every comment is written here — staff and employee alike — so the
 * `task_comment` notification (§3d.5) is enqueued from this function
 * alone, to the assignee of an open task who is not the author. An employee
 * passes their own record for `lockAuthor`.
 */
export async function insertComment(
  tx: Tx, businessId: string, taskId: string, actorUserId: string, body: string, authorEmployeeId?: string,
): Promise<EventView> {
  await lockAuthor(tx, businessId, actorUserId, authorEmployeeId);
  const [row] = await tx.insert(taskEvent)
    .values({ businessId, taskId, kind: 'comment', actorUserId, body, createdAt: feedTime })
    .returning({ id: taskEvent.id });
  const [open] = await tx.select({ assignee: task.assigneeEmployeeId }).from(task)
    .where(and(eq(task.businessId, businessId), eq(task.id, taskId), isNull(task.completedAt)));
  if (open?.assignee) await notifyTaskPeople(tx, businessId, 'task_comment', actorUserId, [{ taskId, employeeId: open.assignee }]);
  const [view] = await taskEvents(tx, businessId, taskId, row.id);
  return view;
}

type EventRow = {
  id: string; kind: 'comment' | 'change'; field: EventField | null; body: string | null;
  before: unknown; after: unknown; actor_user_id: string | null; created_at: string;
};

/** The feed oldest first (or one event of it), with the names it refers to resolved. */
export async function taskEvents(tx: Tx, businessId: string, taskId: string, eventId?: string): Promise<EventView[]> {
  const { rows } = await tx.execute(sql`
    select id, kind, field, body, before, after, actor_user_id, extract(epoch from created_at) as created_at
    from tasks.task_event
    where business_id = ${businessId} and task_id = ${taskId} ${eventId ? sql`and id = ${eventId}` : sql``}
    order by created_at, id`);
  const events = rows as EventRow[];

  const actorIds = [...new Set(events.map((event) => event.actor_user_id).filter((id): id is string => id !== null))];
  const actors = new Map<string, string | null>();
  if (actorIds.length > 0) {
    // An erased person's link is gone, so they fall to the email branch, which
    // only a current owner or manager of this business reaches.
    const { rows: found } = await tx.execute(sql`
      select u.id,
        (select e.first_name || ' ' || e.last_name from public.employee e
          where e.user_id = u.id and e.business_id = ${businessId} and e.erased_at is null
          order by e.created_at limit 1) as employee_name,
        case when exists (select 1 from public.membership m where m.user_id = u.id and m.business_id = ${businessId}
          and m.role in ('owner', 'location_manager')) then u.email end as staff_email
      from public."user" u where u.id = any(${sql.param(actorIds)}::uuid[])`);
    for (const row of found as { id: string; employee_name: string | null; staff_email: string | null }[]) {
      actors.set(row.id, row.employee_name ?? row.staff_email);
    }
  }

  const refIds = (field: EventField) => events.filter((event) => event.field === field)
    .flatMap((event) => [event.before, event.after]).filter((id): id is string => typeof id === 'string');
  const labels = new Map<string, string>();
  const people = [...new Set(refIds('assignee'))];
  if (people.length > 0) {
    const { rows: found } = await tx.execute(sql`
      select id, first_name, last_name from public.employee
      where business_id = ${businessId} and id = any(${sql.param(people)}::uuid[])`);
    for (const row of found as { id: string; first_name: string; last_name: string }[]) {
      labels.set(row.id, personName({ firstName: row.first_name, lastName: row.last_name }));
    }
  }
  const sections = [...new Set(refIds('section'))];
  if (sections.length > 0) {
    const { rows: found } = await tx.execute(sql`
      select id, name from tasks.section where business_id = ${businessId} and id = any(${sql.param(sections)}::uuid[])`);
    for (const row of found as { id: string; name: string }[]) labels.set(row.id, row.name);
  }
  // A tombstone keeps its name after removal and loses it to erasure (§3d.8).
  const files = [...new Set(refIds('attachment'))];
  if (files.length > 0) {
    const { rows: found } = await tx.execute(sql`
      select id, name from tasks.attachment
      where business_id = ${businessId} and id = any(${sql.param(files)}::uuid[]) and name is not null`);
    for (const row of found as { id: string; name: string }[]) labels.set(row.id, row.name);
  }

  const label = (value: unknown) => (typeof value === 'string' ? labels.get(value) ?? null : null);
  return events.map((event) => ({
    id: event.id,
    kind: event.kind,
    field: event.field,
    body: event.body,
    before: event.before,
    after: event.after,
    beforeLabel: label(event.before),
    afterLabel: label(event.after),
    actorUserId: event.actor_user_id,
    // Only erasure leaves a comment without an author (§3d.6); a change without one is the system's.
    actorName: event.actor_user_id === null
      ? (event.kind === 'comment' ? ERASED_NAME : null)
      : actors.get(event.actor_user_id) ?? null,
    createdAt: new Date(Number(event.created_at) * 1000).toISOString(),
  }));
}
