import type { TaskView } from '../server/views';

// Multi-select on the project page (tasks.md §3d.7): ⌘/Ctrl-click or
// `X` toggles a task, Shift-click or Shift+X adds the run from the last toggled
// one, in reading order. A bulk action is one `updateTasks` patch; its undo puts
// each task back as it was, so it groups the tasks by their earlier value.

/** The next selection after a toggle or a range pick among the tasks a view shows, in reading order. */
export function nextSelection(selected: ReadonlySet<string>, order: string[], anchor: string | null, id: string, range: boolean): Set<string> {
  const next = new Set(selected);
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (range && from !== -1 && to !== -1) {
    for (const other of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(other);
  } else if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export type BulkPatch = { assigneeEmployeeId?: string | null; dueOn?: string | null; sectionId?: string; completed?: boolean };
export type BulkField = 'assignee' | 'due' | 'completed';

/** The `updateTasks` calls that put the tasks' `field` back to what `before` held; one per earlier value. */
export function restorePatches(before: TaskView[], field: BulkField): { ids: string[]; patch: Record<string, unknown> }[] {
  const groups = new Map<string, { ids: string[]; patch: Record<string, unknown> }>();
  for (const task of before) {
    const patch: Record<string, unknown> | null = field === 'assignee'
      ? { assigneeEmployeeId: task.assigneeEmployeeId }
      : field === 'due'
        ? (task.dueOn === null ? { dueOn: null } : { dueOn: task.dueOn, dueTime: task.dueTime })
        : (task.completedAt === null ? { completed: false } : null);
    if (!patch) continue;
    const key = JSON.stringify(patch);
    const group = groups.get(key) ?? { ids: [], patch };
    group.ids.push(task.id);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Moves that put tasks back where they were: by section, lowest position first, so each lands at its old index. */
export function restoreMoves(before: TaskView[]): { id: string; sectionId: string; index: number }[] {
  return [...before]
    .sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.position - b.position)
    .map((task) => ({ id: task.id, sectionId: task.sectionId, index: task.position }));
}
