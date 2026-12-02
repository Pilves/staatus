import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { taskChecklistItem } from '@/db/schema';
import type { Tx } from '@/db/tx';
import type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
import { index, lockStaffTask, parse, pathId, Refusal, staff, text } from './core';
import { recordChanges } from './events';

// One level of checklist under a task (§3d.2): at most 50 items, dense
// positions within the task. Every write records one `checklist` change event
// (the fact and the actor, not the text) and returns the whole list in order.

const MAX_ITEMS = 50;

export type ChecklistItemView = {
  id: string;
  text: string;
  position: number;
  doneAt: string | null;
  doneByUserId: string | null;
};

export async function checklistOf(tx: Tx, businessId: string, taskId: string): Promise<ChecklistItemView[]> {
  const rows = await tx.select({
    id: taskChecklistItem.id,
    text: taskChecklistItem.text,
    position: taskChecklistItem.position,
    doneAt: taskChecklistItem.doneAt,
    doneByUserId: taskChecklistItem.doneByUserId,
  }).from(taskChecklistItem)
    .where(and(eq(taskChecklistItem.businessId, businessId), eq(taskChecklistItem.taskId, taskId)))
    .orderBy(asc(taskChecklistItem.position), asc(taskChecklistItem.id));
  return rows.map((row) => ({ ...row, doneAt: row.doneAt?.toISOString() ?? null }));
}

async function writeItemOrder(tx: Tx, businessId: string, ids: string[]) {
  if (ids.length === 0) return;
  await tx.execute(sql`
    update tasks.checklist_item c set position = o.ord - 1
    from unnest(${sql.param(ids)}::uuid[]) with ordinality as o(id, ord)
    where c.id = o.id and c.business_id = ${businessId} and c.position <> o.ord - 1`);
}

/** The task an item belongs to; the caller then locks that task's project. */
export async function taskOfItem(tx: Tx, businessId: string, itemId: string): Promise<string> {
  const [row] = await tx.select({ taskId: taskChecklistItem.taskId }).from(taskChecklistItem)
    .where(and(eq(taskChecklistItem.id, itemId), eq(taskChecklistItem.businessId, businessId)));
  if (!row) throw new Refusal('not_found');
  return row.taskId;
}

/** An item of a staff-writable task, re-read under the project lock. */
async function lockItem(tx: Tx, access: TenantStaffAccess, itemId: string) {
  const { task } = await lockStaffTask(tx, access, await taskOfItem(tx, access.businessId, itemId));
  const items = await checklistOf(tx, access.businessId, task.id);
  if (!items.some((item) => item.id === itemId)) throw new Refusal('not_found');
  return { taskId: task.id, items };
}

async function changed(tx: Tx, businessId: string, userId: string, taskId: string) {
  await recordChanges(tx, businessId, userId, [{ taskId, field: 'checklist' }]);
  return { checklist: await checklistOf(tx, businessId, taskId) };
}

const addInput = z.object({ text: text(200), index: index.optional() }).strict();

export async function addChecklistItem(request: OwnerRequest, taskId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(addInput, input);
    const { task } = await lockStaffTask(tx, access, pathId(taskId));
    const items = await checklistOf(tx, access.businessId, task.id);
    if (items.length >= MAX_ITEMS) throw new Refusal('invalid_input');
    const [created] = await tx.insert(taskChecklistItem)
      .values({ businessId: access.businessId, taskId: task.id, text: data.text, position: items.length })
      .returning({ id: taskChecklistItem.id });
    if (data.index !== undefined) {
      const ids = items.map((item) => item.id);
      ids.splice(Math.min(Math.max(data.index, 0), ids.length), 0, created.id);
      await writeItemOrder(tx, access.businessId, ids);
    }
    return changed(tx, access.businessId, access.userId, task.id);
  });
}

const textInput = z.object({ text: text(200) }).strict();

export async function updateChecklistItem(request: OwnerRequest, itemId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(textInput, input);
    const { taskId } = await lockItem(tx, access, pathId(itemId));
    await tx.update(taskChecklistItem).set({ text: data.text })
      .where(and(eq(taskChecklistItem.id, itemId), eq(taskChecklistItem.businessId, access.businessId)));
    return changed(tx, access.businessId, access.userId, taskId);
  });
}

const moveInput = z.object({ index }).strict();

export async function moveChecklistItem(request: OwnerRequest, itemId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(moveInput, input);
    const { taskId, items } = await lockItem(tx, access, pathId(itemId));
    const ids = items.map((item) => item.id).filter((id) => id !== itemId);
    ids.splice(Math.min(Math.max(data.index, 0), ids.length), 0, itemId);
    await writeItemOrder(tx, access.businessId, ids);
    return changed(tx, access.businessId, access.userId, taskId);
  });
}

export async function deleteChecklistItem(request: OwnerRequest, itemId: string) {
  return staff(request, async (tx, access) => {
    const { taskId, items } = await lockItem(tx, access, pathId(itemId));
    await tx.delete(taskChecklistItem)
      .where(and(eq(taskChecklistItem.id, itemId), eq(taskChecklistItem.businessId, access.businessId)));
    await writeItemOrder(tx, access.businessId, items.map((item) => item.id).filter((id) => id !== itemId));
    return changed(tx, access.businessId, access.userId, taskId);
  });
}

export const doneInput = z.object({ done: z.boolean() }).strict();

/** Ticking, shared with the employee's own (§3d.4 `setMyChecklistItemDone`). Unchanged ticks record nothing. */
export async function writeItemDone(tx: Tx, businessId: string, userId: string, taskId: string, itemId: string, done: boolean) {
  const updated = await tx.update(taskChecklistItem)
    .set(done ? { doneAt: sql`now()`, doneByUserId: userId } : { doneAt: null, doneByUserId: null })
    .where(and(
      eq(taskChecklistItem.id, itemId),
      eq(taskChecklistItem.businessId, businessId),
      done ? sql`${taskChecklistItem.doneAt} is null` : sql`${taskChecklistItem.doneAt} is not null`,
    ))
    .returning({ id: taskChecklistItem.id });
  if (updated.length === 0) return { checklist: await checklistOf(tx, businessId, taskId) };
  return changed(tx, businessId, userId, taskId);
}

export async function setChecklistItemDone(request: OwnerRequest, itemId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const { done } = parse(doneInput, input);
    const { taskId } = await lockItem(tx, access, pathId(itemId));
    return writeItemDone(tx, access.businessId, access.userId, taskId, itemId, done);
  });
}
