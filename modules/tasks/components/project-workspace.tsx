'use client';

import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition,
  type FormEvent, type KeyboardEvent,
} from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Archive, Check, FileArrowUp, Kanban, Keyboard, ListBullets, PencilSimple, Repeat, Trash } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu, type MenuItem } from '@/components/kit/menu';
import { buttonClass, fieldClass, labelClass, secondaryButtonClass } from '@/components/kit/form-styles';
import type { AssigneeOption } from '../server/assignees';
import type { SectionOrder } from '../server/order';
import type { ProjectView } from '../server/projects';
import type { DayShifts } from '../server/shifts';
import type { TaskView } from '../server/views';
import { askForDraft, draftLine } from './ask-draft';
import { AskDock, useWhenText, type NewTask } from './ask-dock';
import { call } from './call';
import {
  applyOrder, counts, dropTarget, isPending, moveLocal, pendingTask, readingOrder, replacePending, stepFrom, tasksIn, upsert, type Section,
} from './board-state';
import { quickAddPeople } from './dock-line';
import { nextSelection, restoreMoves, restorePatches, type BulkField, type BulkPatch } from './selection';
import { BULK_LIMIT, SelectionBar } from './selection-bar';
import { capture, exitShell, fadeOut, flyIn, play, reducedMotion, type Rects } from './motion';
import styles from './motion.module.css';
import { TaskPanel, type PanelField } from './task-panel';
import { DelayedLabel } from './delayed-label';
import { BoardView, ListView } from './task-views';
import { inLane, weekLanes, weekOrder } from './week-state';
import { useLaneLabel, WeekView } from './week-view';
import { WorkspaceContext, type DropAt, type Workspace } from './workspace-context';

// The project page's client state: one optimistic board seeded from
// the server read and reconciled with each operation's response, never a
// `router.refresh` per action (§3d.3 "Order"). The Board and List read it
// through `WorkspaceContext`; the dock and the task panel (WP6) write into it,
// and while tasks are selected the bulk bar (`selection-bar.tsx`, WP16) takes
// the dock's place. The Week plan (WP15) shows the week's part of the same
// tasks; the assistant (WP9) attaches here.

export type ViewName = 'week' | 'board' | 'list';

type Notice = { text: string; undo: boolean; error: boolean; generation: number };
type Undo = () => Promise<string | null>;

const views: ViewName[] = ['week', 'board', 'list'];

const fine = [
  (callback: () => void) => {
    const list = window.matchMedia('(pointer: fine)');
    list.addEventListener('change', callback);
    return () => list.removeEventListener('change', callback);
  },
  () => window.matchMedia('(pointer: fine)').matches,
  () => false,
] as const;

type Moved = { task: TaskView; order: SectionOrder[] };
type Batch = { tasks: TaskView[]; order: SectionOrder[] };

/**
 * The slot under the pointer among a section's cards or rows (the dragged one
 * left out), and where its insertion line goes: half a gap above the card it
 * lands before, or below the last one.
 */
function slotAt(list: HTMLElement, draggedId: string, clientY: number) {
  const items = Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-task-id]')).filter((el) => el.dataset.taskId !== draggedId);
  let slot = items.findIndex((el) => { const r = el.getBoundingClientRect(); return clientY < r.top + r.height / 2; });
  if (slot === -1) slot = items.length;
  const half = (parseFloat(getComputedStyle(list).rowGap) || 0) / 2;
  const last = items[items.length - 1];
  const y = slot < items.length ? items[slot].offsetTop - half : last ? last.offsetTop + last.offsetHeight + half : 4;
  return { slot, y };
}

export function ProjectWorkspace(props: {
  project: ProjectView;
  sections: Section[];
  tasks: TaskView[];
  assignees: AssigneeOption[];
  today: string;
  timeZone: string;
  view: ViewName;
  /** Any date of the week the Week plan shows. */
  week: string;
  /** That week's shifts at the location; null until the page has read them. */
  shifts: DayShifts[] | null;
  showCompleted: boolean;
  /** Ask and Ctrl/⌘+Enter in the dock: only with an assistant configured. */
  assistantEnabled: boolean;
}) {
  const { showCompleted, today, timeZone } = props;
  const t = useTranslations('OwnerTasks');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const whenText = useWhenText();
  const [project, setProject] = useState(props.project);
  const [sections, setSections] = useState(props.sections);
  const [tasks, setTasks] = useState(props.tasks);
  // The URL's view wins: Back to this page can reuse a render made before a tab changed it.
  const [view, setView] = useState(() => views.find((name) => name === params.get('view')) ?? props.view);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [holding, setHolding] = useState<ReadonlySet<string>>(new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<DropAt | null>(null);
  const [target, setTarget] = useState(props.sections[0]?.id ?? '');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [panelFocus, setPanelFocus] = useState<{ id: string; field: PanelField } | null>(null);
  // The key a task's card first rendered under: the card that flew in while
  // pending stays mounted when the server's task replaces it.
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  const [doneSwitching, startDoneSwitch] = useTransition();
  const canDragPointer = useSyncExternalStore(...fine);

  const viewRef = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLInputElement | null>(null);
  const shortcuts = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<{ before: Rects; settle?: { id: string; from: DOMRect } } | null>(null);
  const flying = useRef<{ id: string; from: DOMRect }[] | null>(null);
  const refocus = useRef<string | null>(null);
  const grab = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  // The dragged task as soon as the drag starts; `dragId` only restyles its card a frame later.
  const dragging = useRef<string | null>(null);
  const timers = useRef(new Map<string, number>());
  const undoEntry = useRef<Undo | null>(null);
  const noticeTimer = useRef(0);
  const noticeGeneration = useRef(0);
  const tasksNow = useRef(tasks);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSeq = useRef(0);
  const anchor = useRef<string | null>(null);
  // One bulk write at a time; `bulkBusy` only shows it.
  const bulkRunning = useRef(false);
  const tabsId = useId();

  const readOnly = project.archivedAt !== null;
  const defaultView: ViewName = project.locationId !== null ? 'week' : 'board';
  const lanes = weekLanes(props.week);
  const laneLabel = useLaneLabel();
  const visible = (task: TaskView) => showCompleted || task.completedAt === null || holding.has(task.id);
  const shown = (sectionId: string) => tasksIn(tasks, sectionId).filter(visible);
  /** The tasks a view shows in a section; in the Week plan, those in one lane. */
  const cell = (sectionId: string, day?: string | null) => shown(sectionId).filter((task) => day === undefined || inLane(task, day));
  const order = (view === 'week' ? weekOrder(tasks, sections, lanes) : readingOrder(tasks, sections))
    .filter((task) => visible(task) && !isPending(task.id));
  const activeId = order.some((task) => task.id === focusId) ? focusId : order[0]?.id ?? null;
  // Only what the view shows counts: a task that left it (completed, deleted) drops out.
  const picked = readOnly ? [] : order.filter((task) => selected.has(task.id));
  const header = counts(tasks);
  const people = quickAddPeople(props.assignees);
  const names = new Map(props.assignees.map((a) => [a.employeeId, a.name]));
  const sectionName = (id: string) => sections.find((s) => s.id === id)?.name ?? '';
  const reason = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.service_unavailable'));

  useEffect(() => { tasksNow.current = tasks; }, [tasks]);

  useLayoutEffect(() => {
    if (pending.current) { play(viewRef.current, pending.current.before, pending.current.settle); pending.current = null; }
    if (flying.current) { flyIn(viewRef.current, flying.current); flying.current = null; }
    if (refocus.current) {
      viewRef.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(refocus.current)}"] [data-task-link]`)?.focus();
      refocus.current = null;
    }
  });

  useEffect(() => {
    const pendingTimers = timers.current;
    return () => { pendingTimers.forEach((timer) => window.clearTimeout(timer)); window.clearTimeout(noticeTimer.current); };
  }, []);

  useEffect(() => {
    if (deleting && !deleteDialog.current?.open) deleteDialog.current?.showModal();
  }, [deleting]);

  const clearNotice = useCallback(() => {
    document.querySelectorAll('[data-tasks-notice]').forEach(exitShell);
    setNotice(null);
  }, []);

  /** The status line at the dock's left: the last action with Undo for 8 seconds (E10), or a sentence. */
  const say = useCallback((text: string, error = false) => {
    undoEntry.current = null;
    window.clearTimeout(noticeTimer.current);
    document.querySelectorAll('[data-tasks-notice]').forEach(exitShell);
    setNotice({ text, undo: false, error, generation: ++noticeGeneration.current });
    noticeTimer.current = window.setTimeout(() => clearNotice(), 6000);
  }, [clearNotice]);

  const offer = useCallback((text: string, run: Undo) => {
    undoEntry.current = run;
    window.clearTimeout(noticeTimer.current);
    document.querySelectorAll('[data-tasks-notice]').forEach(exitShell);
    setNotice({ text, undo: true, error: false, generation: ++noticeGeneration.current });
    noticeTimer.current = window.setTimeout(() => { undoEntry.current = null; clearNotice(); }, 8000);
  }, [clearNotice]);

  const undo = useCallback(async () => {
    const run = undoEntry.current;
    if (!run) return false;
    undoEntry.current = null;
    window.clearTimeout(noticeTimer.current);
    clearNotice();
    const refused = await run();
    say(refused ?? t('undone'), refused !== null);
    return true;
  }, [clearNotice, say, t]);

  // ⌘Z / Ctrl+Z outside a text field undoes the last move, completion or add (E10).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
      if ((event.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (!undoEntry.current) return;
      event.preventDefault();
      void undo();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [undo]);

  const animate = () => { pending.current = { before: capture(viewRef.current) }; };

  // --- Moving -------------------------------------------------------------

  function moveTo(id: string, sectionId: string, slot: number, how: 'drag' | 'menu' | 'key', settle?: DOMRect, day?: string | null) {
    const moved = tasks.find((task) => task.id === id);
    if (!moved || readOnly || isPending(id)) return;
    // A slot in a Week plan cell counts that lane's tasks; the server's index still counts the whole section.
    const place = dropTarget(tasks, moved, sectionId, slot, (task) => visible(task) && (day === undefined || inLane(task, day)));
    const redate = day !== undefined && !inLane(moved, day);
    if (sectionId === moved.sectionId && !redate && place.slot === cell(sectionId, day).findIndex((task) => task.id === id)) return;
    const from = { sectionId: moved.sectionId, position: moved.position, dueOn: moved.dueOn, dueTime: moved.dueTime };
    const dated = redate ? { dueOn: day } : {};
    // Keyboard focus and writes remain immediate; reduced motion adds only opacity feedback.
    // A menu move remounts the card in its new place, so focus follows it there as after a key move.
    if (how !== 'drag') refocus.current = id;
    if (how !== 'key' || reducedMotion()) pending.current = { before: capture(viewRef.current), settle: settle ? { id, from: settle } : undefined };
    setTasks((all) => moveLocal(all, id, sectionId, place.position)
      .map((task) => (task.id === id && redate ? { ...task, dueOn: day, dueTime: day === null ? null : task.dueTime } : task)));
    const count = cell(sectionId, day).filter((task) => task.id !== id).length + 1;
    setAnnouncement(redate
      ? t('movedToDayAnnounce', { day: laneLabel(day), section: sectionName(sectionId) })
      : t('movedAnnounce', { section: sectionName(sectionId), index: place.slot + 1, count }));

    void call<Moved>(`/api/owner/tasks/${id}/move`, 'POST', { sectionId, index: place.index, ...dated }).then((result) => {
      if ('error' in result) {
        if (how !== 'key' || reducedMotion()) animate();
        setTasks((all) => moveLocal(all, id, from.sectionId, from.position)
          .map((task) => (task.id === id ? { ...task, dueOn: from.dueOn, dueTime: from.dueTime } : task)));
        say(t('moveRefused', { reason: reason(result.error) }), true);
        return;
      }
      setTasks((all) => upsert(applyOrder(all, result.order), [result.task]));
      offer(t('movedNotice'), async () => {
        const now = tasksNow.current.find((task) => task.id === id);
        if (!now || now.sectionId !== sectionId || (redate && !inLane(now, day ?? null))) return t('undoStale');
        // A move to No date dropped the time, so the date goes back with its time in the same write.
        const back = await call<Moved>(`/api/owner/tasks/${id}/move`, 'POST', {
          sectionId: from.sectionId, index: from.position, ...(redate ? { dueOn: from.dueOn, ...(day === null ? { dueTime: from.dueTime } : {}) } : {}),
        });
        if ('error' in back) return back.error === 'not_found' ? t('undoStale') : t('undoRefused', { reason: reason(back.error) });
        animate();
        setTasks((all) => upsert(applyOrder(all, back.order), [back.task]));
        return null;
      });
    });
  }

  function keyMove(task: TaskView, key: string) {
    // In the Week plan a task moves within its day, and Alt+Left/Right takes it to the day before or after.
    const lane = view === 'week' ? task.dueOn ?? null : undefined;
    const list = cell(task.sectionId, lane);
    const at = list.findIndex((other) => other.id === task.id);
    if (key === 'ArrowUp' && at > 0) moveTo(task.id, task.sectionId, at - 1, 'key', undefined, lane);
    if (key === 'ArrowDown' && at < list.length - 1) moveTo(task.id, task.sectionId, at + 1, 'key', undefined, lane);
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && lane !== undefined) {
      const next = lanes[lanes.indexOf(lane) + (key === 'ArrowLeft' ? -1 : 1)];
      if (next !== undefined) moveTo(task.id, task.sectionId, Math.min(at, cell(task.sectionId, next).length), 'key', undefined, next);
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const next = sections[sections.findIndex((s) => s.id === task.sectionId) + (key === 'ArrowLeft' ? -1 : 1)];
      if (next) moveTo(task.id, next.id, Math.min(at, shown(next.id).length), 'key');
    }
  }

  // --- Completion -------------------------------------------------------

  function release(id: string) {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setHolding((all) => { const next = new Set(all); next.delete(id); return next; });
  }

  /** Completed with "Show done" off: holds 1.2s with Undo, then leaves an empty exit shell. */
  function hold(id: string) {
    setHolding((all) => new Set(all).add(id));
    timers.current.set(id, window.setTimeout(() => {
      const el = viewRef.current?.querySelector(`[data-task-id="${CSS.escape(id)}"]`) ?? null;
      fadeOut(el, () => { animate(); release(id); });
    }, 1200));
  }

  function setCompletedLocal(id: string, completedAt: string | null) {
    setTasks((all) => all.map((task) => (task.id === id ? { ...task, completedAt, overdue: completedAt ? false : task.overdue } : task)));
  }

  function toggle(id: string) {
    const task = tasks.find((other) => other.id === id);
    if (!task || readOnly || isPending(id)) return;
    const completed = task.completedAt === null;
    setCompletedLocal(id, completed ? new Date().toISOString() : null);
    if (completed && !showCompleted) hold(id);
    else release(id);
    setAnnouncement(t(completed ? 'completedAnnounce' : 'reopenedAnnounce', { title: task.title }));

    void call<{ task: TaskView }>(`/api/owner/tasks/${id}/complete`, 'POST', { completed }).then((result) => {
      if ('error' in result) {
        release(id);
        setTasks((all) => all.map((other) => (other.id === id ? task : other)));
        say(t('completeRefused', { reason: reason(result.error) }), true);
        return;
      }
      setTasks((all) => upsert(all, [result.task]));
      offer(t(completed ? 'completedNotice' : 'reopenedNotice'), async () => {
        const now = tasksNow.current.find((other) => other.id === id);
        if (!now || (now.completedAt !== null) !== completed) return t('undoStale');
        const back = await call<{ task: TaskView }>(`/api/owner/tasks/${id}/complete`, 'POST', { completed: !completed });
        if ('error' in back) return back.error === 'not_found' ? t('undoStale') : t('undoRefused', { reason: reason(back.error) });
        release(id);
        setTasks((all) => upsert(all, [back.task]));
        return null;
      });
    });
  }

  // --- Adding -------------------------------------------------------------

  function undoAdd(ids: string[]): Undo {
    return async () => {
      for (const id of ids) {
        const result = await call<{ order: SectionOrder[] }>(`/api/owner/tasks/${id}`, 'DELETE');
        if ('error' in result) return result.error === 'not_found' ? t('undoStale') : t('undoRefused', { reason: reason(result.error) });
        animate();
        setTasks((all) => applyOrder(all.filter((task) => task.id !== id), result.order));
      }
      return null;
    };
  }

  /** The dock's writes, one after another, so the server appends them in the order they were typed. */
  function inTurn<T>(write: () => Promise<T>): Promise<T> {
    const next = writes.current.then(write);
    writes.current = next;
    return next;
  }

  /** Enter in the dock: the card is on the board at once; the server's task replaces it, or a refusal takes it off. */
  function create(sectionId: string, task: NewTask, from: DOMRect) {
    const card = pendingTask(++pendingSeq.current, {
      projectId: project.id, sectionId, ...task, assigneeName: task.assigneeEmployeeId ? names.get(task.assigneeEmployeeId) ?? null : null,
    }, new Date().toISOString());
    flying.current = [{ id: card.id, from }];
    setTasks((all) => [...all, card]);
    return inTurn(() => call<{ task: TaskView; order: SectionOrder[] }>('/api/owner/tasks', 'POST', { sectionId, ...task })).then((result) => {
      if ('error' in result) {
        const el = viewRef.current?.querySelector(`[data-task-id="${CSS.escape(card.id)}"]`) ?? null;
        fadeOut(el, () => setTasks((all) => all.filter((other) => other.id !== card.id)));
        return reason(result.error);
      }
      setKeys((all) => new Map(all).set(result.task.id, card.id));
      setTasks((all) => replacePending(all, card.id, result.task, result.order));
      setAnnouncement(t('addedAnnounce', { title: result.task.title, section: sectionName(sectionId) }));
      offer(t('addedNotice'), undoAdd([result.task.id]));
      return null;
    });
  }

  async function createMany(sectionId: string, items: NewTask[], from: DOMRect[]) {
    const result = await inTurn(() => call<{ tasks: TaskView[]; order: SectionOrder[] }>(
      '/api/owner/tasks/batch', 'POST', { sectionId, tasks: items }));
    if ('error' in result) return reason(result.error);
    flying.current = result.tasks.map((task, index) => ({ id: task.id, from: from[index] ?? new DOMRect() }));
    setTasks((all) => upsert(applyOrder(all, result.order), result.tasks));
    setAnnouncement(t('addedManyAnnounce', { count: result.tasks.length, section: sectionName(sectionId) }));
    offer(t('addedManyNotice', { count: result.tasks.length }), undoAdd(result.tasks.map((task) => task.id)));
    return null;
  }

  /** The assistant's draft for a dock line, as Draft rows aimed at the section it chose in this project. */
  async function ask(line: string) {
    const answer = await askForDraft(line, { project: project.name, section: sectionName(target), sectionId: target }, locale);
    if ('error' in answer) return { note: t(answer.error === 'busy' ? 'askBusy' : 'askFailed') };
    if (!('tasks' in answer)) return { note: answer.text || t('askNoDraft') };
    if (sections.some((section) => section.id === answer.sectionId)) setTarget(answer.sectionId);
    const lines = answer.tasks.map((task) => draftLine(task, people));
    return { rows: lines, note: lines.some((line) => line.dropped) ? t('askAssigneeDropped') : null };
  }

  // --- Selection and bulk edit ----------------------------------------------

  function select(id: string, range: boolean) {
    if (readOnly || isPending(id)) return;
    const next = nextSelection(selected, order.map((task) => task.id), anchor.current, id, range);
    if (!range) anchor.current = id;
    setSelected(next);
    setAnnouncement(t('selection.announce', { count: order.filter((task) => next.has(task.id)).length }));
  }

  /** Back to the focused task, or to the view when the selected tasks just left it. */
  function clearSelection(toView = false) {
    setSelected(new Set());
    anchor.current = null;
    setAnnouncement(t('selection.announce', { count: 0 }));
    if (activeId && !toView) focusTask(activeId); else viewRef.current?.focus();
  }

  /** Puts the tasks back after a bulk write; the undo entry is the whole set, as the write was (§3d.3 "Batch writes"). */
  function undoBulk(before: TaskView[], field: BulkField | 'section', still: (now: TaskView) => boolean): Undo {
    return async () => {
      const now = before.map((task) => tasksNow.current.find((other) => other.id === task.id));
      if (now.some((task) => !task || !still(task))) return t('undoStale');
      const refused = (error: string) => (error === 'not_found' ? t('undoStale') : t('undoRefused', { reason: reason(error) }));
      if (field === 'section') {
        for (const move of restoreMoves(before)) {
          const back = await call<Moved>(`/api/owner/tasks/${move.id}/move`, 'POST', { sectionId: move.sectionId, index: move.index });
          if ('error' in back) return refused(back.error);
          animate();
          setTasks((all) => upsert(applyOrder(all, back.order), [back.task]));
        }
        return null;
      }
      for (const { ids, patch } of restorePatches(before, field)) {
        const back = await call<Batch>('/api/owner/tasks/batch', 'PATCH', { ids, patch });
        if ('error' in back) return refused(back.error);
        animate();
        setTasks((all) => upsert(applyOrder(all, back.order), back.tasks));
      }
      return null;
    };
  }

  /** One `updateTasks` write for the whole selection, one notice and one undo entry. */
  async function bulk(patch: BulkPatch, field: BulkField | 'section', notice: string) {
    const before = field === 'section' ? picked.filter((task) => task.sectionId !== patch.sectionId)
      : field === 'completed' ? picked.filter((task) => task.completedAt === null) : picked;
    if (before.length === 0 || before.length > BULK_LIMIT || bulkRunning.current) return;
    bulkRunning.current = true;
    setBulkBusy(true);
    const result = await call<Batch>('/api/owner/tasks/batch', 'PATCH', { ids: before.map((task) => task.id), patch });
    bulkRunning.current = false;
    setBulkBusy(false);
    if ('error' in result) { say(t('selection.refused', { reason: reason(result.error) }), true); return; }
    animate();
    setTasks((all) => upsert(applyOrder(all, result.order), result.tasks));
    // Completed tasks leave the open view, so the selection goes with them.
    if (patch.completed) clearSelection(true);
    setAnnouncement(notice);
    const after = new Map(result.tasks.map((task) => [task.id, task]));
    const same = (a: TaskView, b: TaskView | undefined) => b !== undefined && (field === 'assignee'
      ? a.assigneeEmployeeId === b.assigneeEmployeeId
      : field === 'due' ? a.dueOn === b.dueOn && a.dueTime === b.dueTime
        : field === 'section' ? a.sectionId === b.sectionId : (a.completedAt === null) === (b.completedAt === null));
    offer(notice, undoBulk(before, field, (now) => same(now, after.get(now.id))));
  }

  /** One `deleteTasks` write for the whole selection, all or nothing; it asked first and has no undo (E10). */
  async function bulkDelete() {
    const doomed = picked;
    if (doomed.length === 0 || doomed.length > BULK_LIMIT || bulkRunning.current) return;
    bulkRunning.current = true;
    setBulkBusy(true);
    const result = await call<{ order: SectionOrder[] }>('/api/owner/tasks/batch', 'DELETE', { ids: doomed.map((task) => task.id) });
    bulkRunning.current = false;
    setBulkBusy(false);
    if ('error' in result) { say(t('selection.refused', { reason: reason(result.error) }), true); return; }
    const gone = new Set(doomed.map((task) => task.id));
    animate();
    setTasks((all) => applyOrder(all.filter((other) => !gone.has(other.id)), result.order));
    clearSelection(true);
    const notice = t('selection.deletedNotice', { count: doomed.length });
    say(notice);
    setAnnouncement(notice);
  }

  // --- Sections -----------------------------------------------------------

  async function addSection(name: string) {
    const result = await call<{ sections: Section[] }>(`/api/owner/tasks/projects/${project.id}/sections`, 'POST', { name });
    if ('error' in result) return reason(result.error);
    setSections(result.sections);
    return null;
  }

  async function renameSection(id: string, name: string) {
    const result = await call<{ sections: Section[] }>(`/api/owner/tasks/sections/${id}`, 'PATCH', { name });
    if ('error' in result) return reason(result.error);
    setSections(result.sections);
    return null;
  }

  function moveSection(id: string, index: number) {
    const before = sections;
    const rest = sections.filter((s) => s.id !== id);
    rest.splice(index, 0, sections.find((s) => s.id === id)!);
    setSections(rest.map((s, position) => ({ ...s, position })));
    void call<{ sections: Section[] }>(`/api/owner/tasks/sections/${id}/move`, 'POST', { index }).then((result) => {
      if ('error' in result) { setSections(before); say(t('sectionRefused', { reason: reason(result.error) }), true); return; }
      setSections(result.sections);
    });
  }

  async function deleteSection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = deleting;
    if (!id) return;
    const moveTasksTo = String(new FormData(event.currentTarget).get('moveTo') ?? '');
    const result = await call<{ sections: Section[]; order: SectionOrder[] }>(
      `/api/owner/tasks/sections/${id}?${new URLSearchParams({ moveTasksTo })}`, 'DELETE');
    setDeleting(null);
    deleteDialog.current?.close();
    if ('error' in result) { say(t('sectionRefused', { reason: reason(result.error) }), true); return; }
    animate();
    setSections(result.sections);
    setTasks((all) => applyOrder(all, result.order));
    if (target === id) setTarget(result.sections[0]?.id ?? '');
  }

  // --- Project ------------------------------------------------------------

  async function patchProject(patch: { name?: string; archived?: boolean }, report?: (message: string) => void) {
    const result = await call<{ project: ProjectView }>(`/api/owner/tasks/projects/${project.id}`, 'PATCH', patch);
    if ('error' in result) {
      const message = t('projectRefused', { reason: reason(result.error) });
      if (report) report(message); else say(message, true);
      return false;
    }
    if (patch.archived) { router.push('/owner/tasks'); return true; }
    setProject(result.project);
    return true;
  }

  async function deleteProject() {
    const result = await call<{ deleted: true }>(`/api/owner/tasks/projects/${project.id}`, 'DELETE');
    if ('error' in result) { say(t('projectRefused', { reason: reason(result.error) }), true); return; }
    router.push('/owner/tasks');
  }

  const projectItems: MenuItem[] = [
    ...(project.locationId !== null ? [{ label: t('recurringTasks'), icon: <Repeat size={18} {...icon} />, href: `/owner/tasks/${project.id}/recurrences` }] : []),
    ...(readOnly ? [] : [{ label: t('renameProject'), icon: <PencilSimple size={18} {...icon} />, onSelect: () => setRenaming(true) }]),
    readOnly
      ? { label: t('unarchiveProject'), icon: <FileArrowUp size={18} {...icon} />, onSelect: () => void patchProject({ archived: false }) }
      : { label: t('archiveProject'), icon: <Archive size={18} {...icon} />, onSelect: () => void patchProject({ archived: true }) },
    ...(readOnly ? [] : [{
      label: t('deleteProject'),
      icon: <Trash size={18} {...icon} />,
      groupStart: true,
      danger: { question: t('deleteProjectQuestion', { name: project.name }), confirm: t('deleteProjectConfirm') },
      onSelect: () => void deleteProject(),
    }]),
  ];

  // --- View, URL and keyboard --------------------------------------------

  function query(change: (q: URLSearchParams) => void) {
    const q = new URLSearchParams(params.toString());
    change(q);
    const text = q.toString();
    return text ? `${pathname}?${text}` : pathname;
  }

  function showView(next: ViewName) {
    setView(next);
    // Every view reads the same state, so this needs no server round trip, except
    // the first time the Week plan needs its week's shifts.
    const url = query((q) => { if (next === defaultView) q.delete('view'); else q.set('view', next); });
    if (next === 'week' && props.shifts === null) router.replace(url, { scroll: false });
    else window.history.replaceState(null, '', url);
  }

  function focusTask(id: string) {
    setFocusId(id);
    viewRef.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"] [data-task-link]`)?.focus();
  }

  /** The keyboard map (E10), active only while focus is in the Board or the List. */
  function onViewKey(event: KeyboardEvent<HTMLDivElement>) {
    const el = event.target as HTMLElement;
    if (event.ctrlKey || event.metaKey || el.closest('input, textarea, select, [popover], dialog')) return;
    const key = event.key;
    if ((key === '/' || key.toLowerCase() === 'n') && !event.altKey && !readOnly) { event.preventDefault(); dock.current?.focus(); return; }
    if (key === '?') { event.preventDefault(); shortcuts.current?.showModal(); return; }
    if (key === 'Escape') {
      event.preventDefault();
      if (picked.length > 0) clearSelection(); else viewRef.current?.focus();
      return;
    }
    const id = el.closest<HTMLElement>('[data-task-id]')?.dataset.taskId ?? null;
    const task = id ? order.find((other) => other.id === id) : null;
    if (!task) {
      if (['j', 'k', 'ArrowDown', 'ArrowUp'].includes(key) && order[0]) { event.preventDefault(); focusTask(activeId ?? order[0].id); }
      return;
    }
    if (event.altKey) {
      if (key.startsWith('Arrow') && !readOnly) { event.preventDefault(); keyMove(task, key); }
      return;
    }
    if (key === 'j' || key === 'ArrowDown' || key === 'k' || key === 'ArrowUp') {
      event.preventDefault();
      const next = stepFrom(order, task.id, key === 'j' || key === 'ArrowDown' ? 1 : -1);
      if (next) focusTask(next.id);
      return;
    }
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && view === 'week') {
      event.preventDefault();
      const lane = task.dueOn ?? null;
      const index = order.filter((other) => inLane(other, lane)).findIndex((other) => other.id === task.id);
      const step = key === 'ArrowLeft' ? -1 : 1;
      for (let i = lanes.indexOf(lane) + step; i >= 0 && i < lanes.length; i += step) {
        const day = order.filter((other) => inLane(other, lanes[i]));
        if (day.length > 0) { focusTask(day[Math.min(index, day.length - 1)].id); return; }
      }
      return;
    }
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && view === 'board') {
      event.preventDefault();
      const at = sections.findIndex((s) => s.id === task.sectionId);
      const index = shown(task.sectionId).filter((other) => !isPending(other.id)).findIndex((other) => other.id === task.id);
      const step = key === 'ArrowLeft' ? -1 : 1;
      for (let i = at + step; i >= 0 && i < sections.length; i += step) {
        const column = shown(sections[i].id).filter((other) => !isPending(other.id));
        if (column.length > 0) { focusTask(column[Math.min(index, column.length - 1)].id); return; }
      }
      return;
    }
    if ((key === 'c' || key === 'C') && !readOnly && !holding.has(task.id)) { event.preventDefault(); toggle(task.id); return; }
    if ((key === 'x' || key === 'X') && !readOnly) { event.preventDefault(); select(task.id, event.shiftKey); return; }
    // A and D (E10) open the task's panel on its assignee or due date.
    if ((key === 'a' || key === 'A' || key === 'd' || key === 'D') && !readOnly && !holding.has(task.id)) {
      event.preventDefault();
      setPanelFocus({ id: task.id, field: key.toLowerCase() === 'a' ? 'assignee' : 'due' });
      router.push(query((q) => q.set('task', task.id)), { scroll: false });
      return;
    }
    if (key === 'm' || key === 'M') {
      event.preventDefault();
      viewRef.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(task.id)}"] [data-task-menu] > button`)?.click();
    }
  }

  // --- Drag and drop (E4: native HTML5, a mouse; touch uses the menu) ------

  const drag: Workspace['drag'] = {
    start(id, event) {
      const rect = event.currentTarget.getBoundingClientRect();
      grab.current = { x: event.clientX - rect.left, y: event.clientY - rect.top, w: rect.width, h: rect.height };
      dragging.current = id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', tasks.find((task) => task.id === id)?.title ?? '');
      // After the browser has taken its drag image: nothing may change under the pointer before that.
      requestAnimationFrame(() => setDragId(id));
    },
    end() { setDragId(null); setDropAt(null); grab.current = null; dragging.current = null; },
    over(sectionId, event, day) {
      const id = dragging.current;
      if (!id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const { slot, y } = slotAt(event.currentTarget, id, event.clientY);
      if (dropAt?.sectionId !== sectionId || dropAt.day !== day || dropAt.slot !== slot || dropAt.y !== y) setDropAt({ sectionId, slot, y, day });
    },
    leave(sectionId, event, day) {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropAt((at) => (at?.sectionId === sectionId && at.day === day ? null : at));
    },
    drop(sectionId, event, day) {
      event.preventDefault();
      const id = dragging.current;
      const g = grab.current;
      dragging.current = null;
      setDragId(null);
      setDropAt(null);
      if (!id) return;
      const { slot } = slotAt(event.currentTarget, id, event.clientY);
      moveTo(id, sectionId, slot, 'drag', g ? new DOMRect(event.clientX - g.x, event.clientY - g.y, g.w, g.h) : undefined, day);
    },
  };

  const workspace: Workspace = {
    sections, shown, holding, activeId, readOnly, canDrag: canDragPointer, dragId, dropAt, selected, select,
    keyOf: (id) => keys.get(id) ?? id,
    taskHref: (id) => query((q) => q.set('task', id)),
    dueText: (task) => (task.dueOn ? whenText(today, task.dueOn, task.dueTime) : ''),
    toggle,
    moveTo,
    renameSection,
    moveSection,
    askDeleteSection: setDeleting,
    addSection,
    drag,
  };

  const deletingSection = sections.find((s) => s.id === deleting);
  const deletingCount = deleting ? shown(deleting).length : 0;
  const status = notice && (
    <p key={notice.generation} data-tasks-notice role={notice.error ? 'alert' : undefined} className={`${styles.enter} flex min-h-8 items-center gap-1.5 rounded-md bg-zinc-50 px-1 text-sm dark:bg-zinc-950 ${notice.error ? 'text-red-700 dark:text-red-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
      <span className="min-w-0">{notice.text}</span>
      {notice.undo && <>
        <span aria-hidden>·</span>
        <button
          type="button"
          onClick={() => void undo()}
          aria-keyshortcuts="Control+Z Meta+Z"
          className="rounded-sm font-medium text-zinc-950 underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:text-zinc-50"
        >
          {t('undo')}
        </button>
      </>}
    </p>
  );

  return (
    <WorkspaceContext value={workspace}>
      <div className={`${styles.surface} contents`}>
      <div className="flex min-h-0 flex-1 flex-col">
        <header className="flex min-h-14 flex-none flex-wrap items-center gap-x-4 gap-y-1 py-2">
          <div className="flex min-w-0 flex-1 basis-full flex-wrap items-baseline gap-x-3 gap-y-0.5 sm:basis-auto">
            <h1 className="min-w-0 text-lg font-medium [overflow-wrap:anywhere]">{project.name}</h1>
            <span className="truncate text-sm text-zinc-600 dark:text-zinc-400">{project.locationName ?? t('businessWide')}</span>
            <span className="text-xs whitespace-nowrap text-zinc-600 tabular-nums dark:text-zinc-400">
              {t('headerCounts', { open: header.open, overdue: header.overdue })}
            </span>
            {readOnly && <span className="text-sm font-medium">{t('archived')}</span>}
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1 sm:gap-2">
            <div role="tablist" aria-label={t('views')} className="inline-flex items-center gap-0.5 rounded-md border border-zinc-300 p-0.5 dark:border-zinc-700">
              {views.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  id={`${tabsId}-${name}`}
                  aria-selected={view === name}
                  aria-controls={`${tabsId}-panel`}
                  tabIndex={view === name ? 0 : -1}
                  onClick={() => showView(name)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    event.preventDefault();
                    const next = views[(views.indexOf(name) + (event.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length];
                    showView(next);
                    document.getElementById(`${tabsId}-${next}`)?.focus();
                  }}
                  className="inline-flex min-h-11 touch-manipulation items-center gap-1 rounded-[5px] px-3 text-sm text-zinc-600 aria-selected:bg-zinc-200 aria-selected:font-medium aria-selected:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-8 dark:text-zinc-400 dark:aria-selected:bg-zinc-800 dark:aria-selected:text-zinc-50"
                >
                  {name === 'board' ? <Kanban size={16} {...icon} /> : <ListBullets size={16} {...icon} />}
                  {t(`view_${name}`)}
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-pressed={showCompleted}
              aria-busy={doneSwitching || undefined}
              onClick={() => startDoneSwitch(() => router.replace(query((q) => {
                q.delete('task');
                if (showCompleted) q.delete('done'); else q.set('done', '1');
              }), { scroll: false }))}
              className="inline-flex h-11 flex-none touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm text-zinc-600 aria-pressed:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-busy:cursor-wait sm:h-9 dark:text-zinc-400 dark:aria-pressed:text-zinc-50"
            >
              <Check size={18} weight={showCompleted ? 'bold' : 'regular'} {...icon} />
              <span>{t('showCompleted')}</span>
            </button>
            <button
              type="button"
              onClick={() => shortcuts.current?.showModal()}
              aria-label={t('shortcutsTitle')}
              aria-keyshortcuts="?"
              className="hidden size-9 place-items-center rounded-md text-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:grid dark:text-zinc-400"
            >
              <Keyboard size={18} {...icon} />
            </button>
            {(project.canManage || project.locationId !== null) && <Menu showTitle label={t('projectActions', { name: project.name })} items={project.canManage ? projectItems : projectItems.slice(0, 1)} />}
          </div>
        </header>

        <div
          ref={viewRef}
          role="tabpanel"
          id={`${tabsId}-panel`}
          aria-labelledby={`${tabsId}-${view}`}
          tabIndex={-1}
          onKeyDown={onViewKey}
          onFocus={(event) => {
            const id = (event.target as HTMLElement).closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
            if (id && id !== focusId) setFocusId(id);
          }}
          className="min-h-0 flex-1 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {view === 'week'
            ? <WeekView lanes={lanes} shifts={props.shifts} today={today} weekHref={(day) => query((q) => { q.delete('task'); if (day) q.set('week', day); else q.delete('week'); })} />
            : view === 'board' ? <BoardView /> : <ListView />}
        </div>

        {readOnly ? (
          <div className="flex h-16 flex-none items-center justify-center border-t border-zinc-300 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
            {status ?? t('archivedNotice')}
          </div>
        ) : (<>
          {picked.length > 0 && <SelectionBar
            count={picked.length}
            sections={sections}
            people={props.assignees}
            busy={bulkBusy}
            status={status}
            onAssign={(employeeId) => void bulk({ assigneeEmployeeId: employeeId }, 'assignee', t(employeeId ? 'selection.assignedNotice' : 'selection.unassignedNotice', { count: picked.length }))}
            onDue={(dueOn) => void bulk({ dueOn }, 'due', t('selection.dueNotice', { count: picked.length }))}
            onMove={(sectionId) => void bulk({ sectionId }, 'section', t('selection.movedNotice', { count: picked.filter((task) => task.sectionId !== sectionId).length, section: sectionName(sectionId) }))}
            onComplete={() => void bulk({ completed: true }, 'completed', t('selection.completedNotice', { count: picked.filter((task) => task.completedAt === null).length }))}
            onDelete={() => void bulkDelete()}
            onClear={() => clearSelection()}
          />}
          {/* Hidden, not unmounted, while the bar has its place: a half-typed line or an open Draft survives. */}
          <div className={picked.length > 0 ? 'hidden' : 'contents'}>
          <AskDock
            sections={sections}
            people={people}
            names={names}
            today={today}
            timeZone={timeZone}
            target={target}
            onTarget={setTarget}
            onCreate={create}
            onCreateMany={createMany}
            onCreateSection={addSection}
            onUndoKey={() => { if (!undoEntry.current) return false; void undo(); return true; }}
            onLeave={() => (activeId ? focusTask(activeId) : viewRef.current?.focus())}
            status={status}
            inputRef={(el) => { dock.current = el; }}
            assistantEnabled={props.assistantEnabled}
            onAsk={ask}
          />
          </div>
        </>)}
        <p aria-live="polite" className="sr-only">{announcement}</p>
      </div>

      <TaskPanel
        tasks={tasks}
        projectId={project.id}
        assignees={props.assignees}
        timeZone={timeZone}
        readOnly={readOnly}
        focus={panelFocus}
        onFocused={() => setPanelFocus(null)}
        onTask={(task, taskOrder = []) => setTasks((all) => upsert(applyOrder(all, taskOrder), [task]))}
        stepHref={(id, step) => {
          const next = stepFrom(order, id, step);
          return next ? query((q) => q.set('task', next.id)) : null;
        }}
      />

      <dialog
        ref={shortcuts}
        aria-labelledby={`${tabsId}-keys`}
        onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
        className={`${styles.dialog} m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-zinc-50 p-6 text-zinc-950 backdrop:bg-zinc-950/40 dark:bg-zinc-950 dark:text-zinc-50`}
      >
        <h2 id={`${tabsId}-keys`} className="text-xl font-medium">{t('shortcutsTitle')}</h2>
        <p className="mt-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('shortcutsIntro')}</p>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {(['dock', 'step', 'column', 'open', 'complete', 'select', 'assign', 'due', 'move', 'reorder', 'undo', 'help', 'escape'] as const).map((name) => (
            <div key={name} className="contents">
              <dt className="font-mono text-xs leading-5 whitespace-nowrap">{t(`keys.${name}`)}</dt>
              <dd className="leading-5">{t(`keyActions.${name}`)}</dd>
            </div>
          ))}
        </dl>
        <form method="dialog" className="mt-6">
          <button type="submit" className={secondaryButtonClass}>{t('close')}</button>
        </form>
      </dialog>

      <dialog
        ref={deleteDialog}
        aria-label={deletingSection ? t('deleteSectionQuestion', { section: deletingSection.name }) : undefined}
        onCancel={(event) => { event.preventDefault(); setDeleting(null); event.currentTarget.close(); }}
        className={`${styles.dialog} m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-zinc-50 p-6 text-zinc-950 backdrop:bg-zinc-950/40 dark:bg-zinc-950 dark:text-zinc-50`}
      >
        {deletingSection && (
          <form onSubmit={(event) => void deleteSection(event)}>
            <h2 className="text-base font-medium text-balance">{t('deleteSectionQuestion', { section: deletingSection.name })}</h2>
            <div className={deletingCount > 0 ? 'mt-4 space-y-2' : 'sr-only'}>
              <label htmlFor={`${tabsId}-move-to`} className={labelClass}>{t('deleteSectionMoveTo', { count: deletingCount })}</label>
              <select id={`${tabsId}-move-to`} name="moveTo" className={fieldClass}>
                {sections.filter((s) => s.id !== deletingSection.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse">
              <button type="submit" className={buttonClass}>{t('deleteSectionConfirm')}</button>
              <button type="button" onClick={(event) => { setDeleting(null); event.currentTarget.closest('dialog')?.close(); }} className={secondaryButtonClass}>{t('cancel')}</button>
            </div>
          </form>
        )}
      </dialog>

      {renaming && (
        <RenameProject
          name={project.name}
          onClose={() => setRenaming(false)}
          onSave={async (name, report) => { const ok = await patchProject({ name }, report); if (ok) { exitShell(document.querySelector('[data-tasks-rename]')); setRenaming(false); } }}
        />
      )}
      </div>
    </WorkspaceContext>
  );
}

function RenameProject({ name, onClose, onSave }: { name: string; onClose: () => void; onSave: (name: string, report: (message: string) => void) => Promise<void> }) {
  const t = useTranslations('OwnerTasks');
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const [settled, setSettled] = useState(0);
  const feedback = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { if (settled) submitting.current = false; }, [settled]);
  useEffect(() => { if (error && !busy) feedback.current?.focus(); }, [error, busy]);
  return (
    <dialog
      ref={(el) => { if (el && !el.open) el.showModal(); }}
      data-tasks-rename
      aria-labelledby={id}
      onClose={onClose}
      onCancel={(event) => { event.preventDefault(); if (submitting.current) return; exitShell(event.currentTarget); onClose(); event.currentTarget.close(); }}
      className={`${styles.dialog} m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-zinc-50 p-6 text-zinc-950 backdrop:bg-zinc-950/40 dark:bg-zinc-950 dark:text-zinc-50`}
    >
      <form
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get('name') ?? '').trim();
          if (!value || submitting.current) return;
          submitting.current = true;
          setError(null);
          setBusy(true);
          try { await onSave(value, setError); }
          finally { setBusy(false); setSettled(value => value + 1); }
        }}
      >
        <h2 id={id} className="text-base font-medium">{t('renameProject')}</h2>
        <label htmlFor={`${id}-name`} className={`${labelClass} mt-4`}>{t('projectName')}</label>
        <input id={`${id}-name`} name="name" defaultValue={name} maxLength={120} required autoFocus disabled={busy} className={`${fieldClass} mt-2`} />
        {error && <p ref={feedback} tabIndex={-1} role="alert" className="mt-3 text-sm text-red-700 focus:outline-none dark:text-red-300">{error}</p>}
        <p role="status" className="sr-only">{busy ? t('savingProject') : ''}</p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse">
          <button type="submit" disabled={busy} aria-busy={busy || undefined} className={buttonClass}>{busy ? <DelayedLabel normal={t('save')} pending={t('savingProject')} /> : t('save')}</button>
          <button type="button" disabled={busy} onClick={(event) => { if (submitting.current) return; const dialog = event.currentTarget.closest('dialog'); exitShell(dialog); onClose(); dialog?.close(); }} className={secondaryButtonClass}>{t('cancel')}</button>
        </div>
      </form>
    </dialog>
  );
}
