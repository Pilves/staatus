import type { SectionView } from '../server/core';
import type { SectionOrder } from '../server/order';
import type { TaskView } from '../server/views';

// The project page keeps one optimistic copy of the board, seeded from the
// server read and reconciled with each operation's response (§3d.3 "Order":
// the client shows a move at once and takes the server's order from the
// response). Tasks are one flat list; a section's tasks are those naming it,
// sorted by `position`. An optimistic move gives the task a fractional
// position between its new neighbours, and the server's order then rewrites
// every position of the sections it touched.

export type Section = SectionView;

/** One section's tasks in board order. */
export function tasksIn(tasks: TaskView[], sectionId: string): TaskView[] {
  return tasks.filter((t) => t.sectionId === sectionId).sort((a, b) => a.position - b.position);
}

/** Every task in reading order: section by section, then position. */
export function readingOrder(tasks: TaskView[], sections: Section[]): TaskView[] {
  return sections.flatMap((section) => tasksIn(tasks, section.id));
}

/** Adopts the server's order of the sections a write touched; tasks this view does not hold are skipped. */
export function applyOrder(tasks: TaskView[], orders: SectionOrder[]): TaskView[] {
  const place = new Map<string, { sectionId: string; position: number }>();
  for (const order of orders) order.taskIds.forEach((id, position) => place.set(id, { sectionId: order.sectionId, position }));
  return tasks.map((t) => {
    const next = place.get(t.id);
    return next && (next.sectionId !== t.sectionId || next.position !== t.position) ? { ...t, ...next } : t;
  });
}

/** Replaces tasks the server returned and appends new ones. */
export function upsert(tasks: TaskView[], incoming: TaskView[]): TaskView[] {
  const fresh = new Map(incoming.map((t) => [t.id, t]));
  const kept = tasks.map((t) => fresh.get(t.id) ?? t);
  const known = new Set(tasks.map((t) => t.id));
  return [...kept, ...incoming.filter((t) => !known.has(t.id))];
}

// A dock line the server has not answered yet: its card is on the
// board at once, at its section's end. It sorts after every position the server
// hands out, in typing order, so an answer that lands between two quick adds
// cannot re-sort them, and nothing acts on it until `replacePending` swaps in the
// server's task.
const PENDING = 'pending:';
const AFTER_SERVER = 1e9;

export const isPending = (id: string) => id.startsWith(PENDING);

export function pendingTask(
  seq: number,
  fields: Pick<TaskView, 'projectId' | 'sectionId' | 'title' | 'assigneeEmployeeId' | 'assigneeName' | 'dueOn' | 'dueTime'>,
  now: string,
): TaskView {
  return {
    ...fields, id: `${PENDING}${seq}`, position: AFTER_SERVER + seq, notes: null, completedAt: null, completedByUserId: null,
    recurrenceId: null, checklistDone: 0, checklistTotal: 0, overdue: false, createdAt: now, updatedAt: now,
  };
}

/** The server's task in place of the pending one, and the server's order of the section it joined. */
export function replacePending(tasks: TaskView[], pendingId: string, task: TaskView, order: SectionOrder[]): TaskView[] {
  return upsert(applyOrder(tasks.filter((t) => t.id !== pendingId), order), [task]);
}

/**
 * A drop at `slot` among the tasks a view shows in `sectionId` (the moved one
 * left out): the server's index, which counts the completed tasks a view
 * without "Show completed" leaves out, and the local position that sorts the
 * task into that slot until the server's order arrives.
 */
export function dropTarget(tasks: TaskView[], moved: TaskView, sectionId: string, slot: number, visible: (t: TaskView) => boolean) {
  const shown = tasksIn(tasks, sectionId).filter((t) => t.id !== moved.id && visible(t));
  const at = Math.min(Math.max(slot, 0), shown.length);
  // Moving down within a section: the task's own place, before the anchor, closes up.
  const shift = (anchor: TaskView) => (moved.sectionId === sectionId && moved.position < anchor.position ? 1 : 0);
  if (shown.length === 0) return { index: Number.MAX_SAFE_INTEGER, position: Number.MAX_SAFE_INTEGER, slot: 0 };
  // An anchor whose own move is still on its way sits between whole positions;
  // the server takes whole indexes, and that move heads for the next one up.
  if (at < shown.length) {
    const anchor = shown[at];
    return { index: Math.ceil(anchor.position) - shift(anchor), position: anchor.position - 0.5, slot: at };
  }
  const last = shown[shown.length - 1];
  return { index: Math.ceil(last.position) + 1 - shift(last), position: last.position + 0.5, slot: at };
}

export function moveLocal(tasks: TaskView[], id: string, sectionId: string, position: number): TaskView[] {
  return tasks.map((t) => (t.id === id ? { ...t, sectionId, position } : t));
}

/** Open and overdue counts for the header, over the tasks this view holds. */
export function counts(tasks: TaskView[]) {
  const open = tasks.filter((t) => t.completedAt === null);
  return { open: open.length, overdue: open.filter((t) => t.overdue).length };
}

/** The task `step` places away in reading order, or null past either end. */
export function stepFrom(order: TaskView[], id: string, step: number): TaskView | null {
  const at = order.findIndex((t) => t.id === id);
  return at === -1 ? null : order[at + step] ?? null;
}

/** Initials for the 20px assignee mark: first letters of the first and last word. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((w) => Array.from(w)[0]?.toLocaleUpperCase() ?? '').join('');
}
