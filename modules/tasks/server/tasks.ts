import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { task } from '@/db/schema';
import type { Tx } from '@/db/tx';
import type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
import { logTaskDelete } from '@/lib/logging';
import { departedHolders, requireAssignable, requireHoldersStay } from './assignees';
import { attachmentsOf } from './attachments';
import { checklistOf } from './checklist';
import {
  dueOn, dueTime, index, lockStaffSection, lockStaffTask, notes, parse, pathId, projectOfTask, projectSections,
  Refusal, sectionIn, staff, staffProject, taskRows, tenantClock, text, uuid,
  type ProjectRow, type TaskRow,
} from './core';
import { changesBetween, insertComment, recordChanges, taskEvents, type Change, type TaskState } from './events';
import { placeAt, sectionOrders, sectionTaskIds, writeTaskOrder } from './order';
import { loadTask, loadTasks, taskIdsIn } from './views';

// Staff task operations (§3d.4). Each write locks the project row first (in
// `core.ts`), records one change event per changed field (`events.ts`) and
// returns the server's order of every section it touched (`order`).

const newTaskShape = {
  title: text(200),
  notes: notes.optional(),
  assigneeEmployeeId: uuid.nullable().optional(),
  dueOn: dueOn.nullable().optional(),
  dueTime: dueTime.nullable().optional(),
};
// `task_due_time_ck`: a time only with a date.
const timeNeedsDate = (value: { dueOn?: string | null; dueTime?: string | null }) => !value.dueTime || Boolean(value.dueOn);

type NewTask = z.output<z.ZodObject<typeof newTaskShape>>;

const createInput = z.object({ sectionId: uuid, ...newTaskShape, index: index.optional() }).strict().refine(timeNeedsDate);
const createManyInput = z.object({
  sectionId: uuid,
  tasks: z.array(z.object(newTaskShape).strict().refine(timeNeedsDate)).min(1).max(20),
}).strict();

export const stateOf = (row: TaskRow): TaskState => ({
  title: row.title,
  notes: row.notes,
  assigneeEmployeeId: row.assigneeEmployeeId,
  dueOn: row.dueOn,
  dueTime: row.dueTime,
  sectionId: row.sectionId,
  completed: row.completedAt !== null,
});

/** Appends tasks to a section in the given order, each with its `created` event and, when assigned, its assignment. */
async function insertTasks(tx: Tx, access: TenantStaffAccess, project: ProjectRow, sectionId: string, items: NewTask[]) {
  await requireAssignable(tx, access, project, items.map((item) => ({ employeeId: item.assigneeEmployeeId, dueOn: item.dueOn ?? null })));
  const start = (await sectionTaskIds(tx, access.businessId, sectionId)).length;
  const created = await tx.insert(task).values(items.map((item, offset) => ({
    businessId: access.businessId,
    projectId: project.id,
    sectionId,
    position: start + offset,
    title: item.title,
    notes: item.notes ?? null,
    assigneeEmployeeId: item.assigneeEmployeeId ?? null,
    dueOn: item.dueOn ?? null,
    dueTime: item.dueOn ? item.dueTime ?? null : null,
    createdByUserId: access.userId,
  }))).returning({ id: task.id });
  await recordChanges(tx, access.businessId, access.userId, created.flatMap((row, offset): Change[] => [
    { taskId: row.id, field: 'created' },
    ...(items[offset].assigneeEmployeeId
      ? [{ taskId: row.id, field: 'assignee' as const, before: null, after: items[offset].assigneeEmployeeId }]
      : []),
  ]));
  return created.map((row) => row.id);
}

/** §3d.4 `createTask`: appended to its section, or placed at `index` (clamped). */
export async function createTask(request: OwnerRequest, input: unknown) {
  return staff(request, async (tx, access) => {
    const { sectionId, index: at, ...item } = parse(createInput, input);
    const { project } = await lockStaffSection(tx, access, sectionId);
    const [id] = await insertTasks(tx, access, project, sectionId, [item]);
    if (at !== undefined) {
      await writeTaskOrder(tx, access.businessId, sectionId, placeAt(await sectionTaskIds(tx, access.businessId, sectionId), id, at));
    }
    const clock = await tenantClock(tx, access.businessId);
    return { task: await loadTask(tx, access.businessId, clock, id), order: await sectionOrders(tx, access.businessId, [sectionId]) };
  });
}

/** §3d.4 `createTasks`: up to 20, appended in order, all or nothing (§3d.3 "Batch writes"). */
export async function createTasks(request: OwnerRequest, input: unknown) {
  return staff(request, async (tx, access) => {
    const { sectionId, tasks: items } = parse(createManyInput, input);
    const { project } = await lockStaffSection(tx, access, sectionId);
    const ids = await insertTasks(tx, access, project, sectionId, items);
    const clock = await tenantClock(tx, access.businessId);
    const created = await loadTasks(tx, access.businessId, clock, taskIdsIn(ids));
    return { tasks: created, order: await sectionOrders(tx, access.businessId, [sectionId]) };
  });
}

const patchShape = {
  title: text(200).optional(),
  notes: notes.optional(),
  assigneeEmployeeId: uuid.nullable().optional(),
  dueOn: dueOn.nullable().optional(),
  dueTime: dueTime.nullable().optional(),
  /** Moves the task to the end of that section of the same project. */
  sectionId: uuid.optional(),
  completed: z.boolean().optional(),
};
const patchInput = z.object(patchShape).strict().refine((value) => Object.keys(value).length > 0);
type Patch = z.output<typeof patchInput>;

/**
 * Applies one patch to tasks of one locked project: one UPDATE for the rows it
 * changes, the section moves appended in the tasks' current order, and one
 * change event per changed field per task.
 */
async function applyPatch(tx: Tx, access: TenantStaffAccess, project: ProjectRow, rows: TaskRow[], patch: Patch) {
  const { businessId } = access;
  if (patch.sectionId !== undefined) await sectionIn(tx, businessId, project.id, patch.sectionId);
  await requireAssignable(tx, access, project, rows.map((row) => ({
    employeeId: patch.assigneeEmployeeId, dueOn: patch.dueOn === undefined ? row.dueOn : patch.dueOn,
  })));
  // A new date that names no assignee keeps each open task's holder, so it is
  // refused once they have left by that day (ADR 0061 amendment); a task this
  // write completes keeps them as history, and one it reopens leaves them off below.
  const redated = patch.dueOn;
  if (redated !== undefined && patch.assigneeEmployeeId === undefined && patch.completed !== true) {
    await requireHoldersStay(tx, businessId, rows.filter((row) => row.completedAt === null && row.dueOn !== redated)
      .map((row) => ({ ...row, dueOn: redated })));
  }
  // A reopen that names no assignee leaves a departed holder off.
  const gone = patch.completed === false && patch.assigneeEmployeeId === undefined
    ? await departedHolders(tx, businessId, rows.filter((row) => row.completedAt !== null)
      .map((row) => ({ ...row, dueOn: patch.dueOn === undefined ? row.dueOn : patch.dueOn })))
    : [];

  const changes: Change[] = [];
  const changed: TaskRow[] = [];
  for (const row of rows) {
    const before = stateOf(row);
    const after: TaskState = {
      title: patch.title ?? before.title,
      notes: patch.notes === undefined ? before.notes : patch.notes,
      assigneeEmployeeId: patch.assigneeEmployeeId === undefined ? before.assigneeEmployeeId : patch.assigneeEmployeeId,
      dueOn: patch.dueOn === undefined ? before.dueOn : patch.dueOn,
      dueTime: patch.dueTime === undefined ? before.dueTime : patch.dueTime,
      sectionId: patch.sectionId ?? before.sectionId,
      completed: patch.completed ?? before.completed,
    };
    if (after.dueOn === null) {
      if (patch.dueTime) throw new Refusal('invalid_input');
      after.dueTime = null;
    }
    const rowChanges = changesBetween(row.id, before, after);
    if (rowChanges.length === 0) continue;
    changes.push(...rowChanges);
    changed.push(row);
  }
  if (changed.length === 0) return [];

  await tx.update(task).set({
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.notes === undefined ? {} : { notes: patch.notes }),
    ...(patch.assigneeEmployeeId === undefined ? {} : { assigneeEmployeeId: patch.assigneeEmployeeId }),
    ...(patch.dueOn === undefined ? {} : { dueOn: patch.dueOn }),
    ...(patch.dueOn === null ? { dueTime: null } : patch.dueTime === undefined ? {} : { dueTime: patch.dueTime }),
    ...(patch.completed === undefined ? {} : completion(access.userId, patch.completed)),
    updatedAt: sql`now()`,
  }).where(and(eq(task.businessId, businessId), sql`${task.id} = any(${sql.param(changed.map((row) => row.id))}::uuid[])`));

  const touched = new Set<string>();
  const target = patch.sectionId;
  const moving = target === undefined ? [] : changed.filter((row) => row.sectionId !== target);
  if (target !== undefined && moving.length > 0) {
    const sectionRank = new Map((await projectSections(tx, businessId, project.id)).map((s) => [s.id, s.position]));
    moving.sort((a, b) => sectionRank.get(a.sectionId)! - sectionRank.get(b.sectionId)! || a.position - b.position);
    await writeTaskOrder(tx, businessId, target, [...await sectionTaskIds(tx, businessId, target), ...moving.map((row) => row.id)]);
    touched.add(target);
    for (const source of new Set(moving.map((row) => row.sectionId))) {
      await writeTaskOrder(tx, businessId, source, await sectionTaskIds(tx, businessId, source));
      touched.add(source);
    }
  }
  await recordChanges(tx, businessId, access.userId, changes);
  await unassignDeparted(tx, businessId, gone);
  return [...touched];
}

/**
 * A reopened task comes back without a holder who is erased or has left by its
 * day, with a system change event, as erasure takes them off open tasks
 * (§3d.6). `gone` comes from `departedHolders`, read before the reopen is written.
 */
async function unassignDeparted(tx: Tx, businessId: string, gone: { taskId: string; employeeId: string }[]) {
  if (gone.length === 0) return;
  await tx.update(task).set({ assigneeEmployeeId: null, updatedAt: sql`now()` })
    .where(and(eq(task.businessId, businessId), sql`${task.id} = any(${sql.param(gone.map((row) => row.taskId))}::uuid[])`));
  await recordChanges(tx, businessId, null, gone.map(({ taskId, employeeId }): Change => ({
    taskId, field: 'assignee', before: employeeId, after: null,
  })));
}

/** Completing stamps when and who; reopening clears both (`task_completed_ck`); completing twice keeps the first stamp. */
export function completion(userId: string, completed: boolean) {
  return completed
    ? {
      completedAt: sql`coalesce(${task.completedAt}, now())`,
      completedByUserId: sql`case when ${task.completedAt} is null then ${userId}::uuid else ${task.completedByUserId} end`,
    }
    : { completedAt: null, completedByUserId: null };
}

/** §3d.4 `updateTask(id, patch)`: title, notes, assignee, due, section (appended there), completion. */
export async function updateTask(request: OwnerRequest, taskId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const patch = parse(patchInput, input);
    const { project, task: row } = await lockStaffTask(tx, access, pathId(taskId));
    const touched = await applyPatch(tx, access, project, [row], patch);
    const clock = await tenantClock(tx, access.businessId);
    return { task: await loadTask(tx, access.businessId, clock, row.id), order: await sectionOrders(tx, access.businessId, touched) };
  });
}

const taskIds = z.array(uuid).min(1).max(100);
const manyInput = z.object({ ids: taskIds, patch: patchInput }).strict();
const deleteManyInput = z.object({ ids: taskIds }).strict();

/**
 * A batch write's tasks: the first one's project locked, then every task read
 * under it. A task of another project is `invalid_input`; one that is missing,
 * another tenant's, or deleted while we waited is `not_found`.
 */
async function lockStaffTasks(tx: Tx, access: TenantStaffAccess, given: string[]) {
  const ids = [...new Set(given)];
  const project = await staffProject(tx, access, await projectOfTask(tx, access.businessId, ids[0]), true);
  const rows = await taskRows(tx, access.businessId, ids);
  if (rows.length !== ids.length) throw new Refusal('not_found');
  if (rows.some((row) => row.projectId !== project.id)) throw new Refusal('invalid_input');
  return { ids, project, rows };
}

/** §3d.4 `updateTasks(ids, patch)`: up to 100 tasks of one project, one patch, all or nothing. */
export async function updateTasks(request: OwnerRequest, input: unknown) {
  return staff(request, async (tx, access) => {
    const { ids: given, patch } = parse(manyInput, input);
    const { ids, project, rows } = await lockStaffTasks(tx, access, given);
    const touched = await applyPatch(tx, access, project, rows, patch);
    const clock = await tenantClock(tx, access.businessId);
    return { tasks: await loadTasks(tx, access.businessId, clock, taskIdsIn(ids)), order: await sectionOrders(tx, access.businessId, touched) };
  });
}

const moveInput = z.object({ sectionId: uuid, index, dueOn: dueOn.nullable().optional(), dueTime: dueTime.nullable().optional() })
  .strict().refine((value) => value.dueTime === undefined || value.dueOn !== undefined).refine(timeNeedsDate);

/**
 * §3d.4 `moveTask`: to `index` of a section (clamped, §3d.3 "Order"), and in
 * the Week plan to a due date too (null: the No date lane, which drops the
 * time), with a time only alongside the date (left out: the task keeps its own).
 */
export async function moveTask(request: OwnerRequest, taskId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(moveInput, input);
    const { businessId } = access;
    const { project, task: row } = await lockStaffTask(tx, access, pathId(taskId));
    await sectionIn(tx, businessId, project.id, data.sectionId);
    const before = stateOf(row);
    const after: TaskState = { ...before, sectionId: data.sectionId };
    if (data.dueOn !== undefined) {
      after.dueOn = data.dueOn;
      after.dueTime = data.dueOn === null ? null : data.dueTime === undefined ? before.dueTime : data.dueTime;
      if (after.dueOn !== before.dueOn || after.dueTime !== before.dueTime) {
        if (row.completedAt === null && after.dueOn !== before.dueOn) await requireHoldersStay(tx, businessId, [{ ...row, dueOn: after.dueOn }]);
        await tx.update(task).set({ dueOn: after.dueOn, dueTime: after.dueTime, updatedAt: sql`now()` })
          .where(and(eq(task.id, row.id), eq(task.businessId, businessId)));
      }
    }
    await writeTaskOrder(tx, businessId, data.sectionId, placeAt(await sectionTaskIds(tx, businessId, data.sectionId), row.id, data.index));
    if (row.sectionId !== data.sectionId) {
      await writeTaskOrder(tx, businessId, row.sectionId, await sectionTaskIds(tx, businessId, row.sectionId));
    }
    await recordChanges(tx, businessId, access.userId, changesBetween(row.id, before, after));
    const clock = await tenantClock(tx, businessId);
    return { task: await loadTask(tx, businessId, clock, row.id), order: await sectionOrders(tx, businessId, [row.sectionId, data.sectionId]) };
  });
}

export const completeInput = z.object({ completed: z.boolean() }).strict();

/** Completion, shared with the employee's own (§3d.3 "Completion"): independent of the section. */
export async function writeCompleted(tx: Tx, businessId: string, userId: string, row: TaskRow, completed: boolean) {
  if ((row.completedAt !== null) === completed) return;
  const gone = completed ? [] : await departedHolders(tx, businessId, [row]);
  await tx.update(task).set({ ...completion(userId, completed), updatedAt: sql`now()` })
    .where(and(eq(task.id, row.id), eq(task.businessId, businessId)));
  await recordChanges(tx, businessId, userId, [{ taskId: row.id, field: 'completed', before: !completed, after: completed }]);
  await unassignDeparted(tx, businessId, gone);
}

/** §3d.4 `setTaskCompleted(id, completed)`. */
export async function setTaskCompleted(request: OwnerRequest, taskId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const { completed } = parse(completeInput, input);
    const { task: row } = await lockStaffTask(tx, access, pathId(taskId));
    await writeCompleted(tx, access.businessId, access.userId, row, completed);
    const clock = await tenantClock(tx, access.businessId);
    return { task: await loadTask(tx, access.businessId, clock, row.id) };
  });
}

/**
 * §3d.4 `deleteTask`: with its checklist and events, as a business decision by
 * an owner or in-scope manager, logged with actor and task id (§3d.3 "Delete").
 */
export async function deleteTask(request: OwnerRequest, taskId: string) {
  const result = await staff(request, async (tx, access) => {
    const { task: row } = await lockStaffTask(tx, access, pathId(taskId));
    await tx.delete(task).where(and(eq(task.id, row.id), eq(task.businessId, access.businessId)));
    await writeTaskOrder(tx, access.businessId, row.sectionId, await sectionTaskIds(tx, access.businessId, row.sectionId));
    return { actorUserId: access.userId, taskId: row.id, order: await sectionOrders(tx, access.businessId, [row.sectionId]) };
  });
  if ('error' in result) return result;
  // After the commit, so the line never records a delete that rolled back.
  logTaskDelete(result.actorUserId, result.taskId);
  return { deleted: true as const, order: result.order };
}

/**
 * §3d.4 `deleteTasks(ids)`: up to 100 tasks of one project deleted as
 * `deleteTask` deletes one, in one transaction, so a refusal deletes none
 * (§3d.3 "Batch writes"). One log line per task, after the commit.
 */
export async function deleteTasks(request: OwnerRequest, input: unknown) {
  const result = await staff(request, async (tx, access) => {
    const { ids: given } = parse(deleteManyInput, input);
    const { ids, rows } = await lockStaffTasks(tx, access, given);
    const { businessId } = access;
    await tx.delete(task).where(and(eq(task.businessId, businessId), sql`${task.id} = any(${sql.param(ids)}::uuid[])`));
    const sections = [...new Set(rows.map((row) => row.sectionId))];
    for (const sectionId of sections) await writeTaskOrder(tx, businessId, sectionId, await sectionTaskIds(tx, businessId, sectionId));
    return { actorUserId: access.userId, taskIds: ids, order: await sectionOrders(tx, businessId, sections) };
  });
  if ('error' in result) return result;
  for (const taskId of result.taskIds) logTaskDelete(result.actorUserId, taskId);
  return { deleted: true as const, order: result.order };
}

/** §3d.4 `getTask`: every field, the checklist, the feed with actor names, its files (§3d.8), and the project's sections for the picker. */
export async function getTask(request: OwnerRequest, taskId: string) {
  return staff(request, async (tx, access) => {
    const id = pathId(taskId);
    const project = await staffProject(tx, access, await projectOfTask(tx, access.businessId, id), false);
    const clock = await tenantClock(tx, access.businessId);
    return {
      task: await loadTask(tx, access.businessId, clock, id),
      checklist: await checklistOf(tx, access.businessId, id),
      events: await taskEvents(tx, access.businessId, id),
      attachments: await attachmentsOf(tx, access.businessId, id),
      sections: await projectSections(tx, access.businessId, project.id),
    };
  });
}

export const commentInput = z.object({ body: text(2000) }).strict();

/** §3d.4 `addComment(taskId, body)`. */
export async function addComment(request: OwnerRequest, taskId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const { body } = parse(commentInput, input);
    const { task: row } = await lockStaffTask(tx, access, pathId(taskId));
    return { event: await insertComment(tx, access.businessId, row.id, access.userId, body) };
  });
}
