'use client';

import { useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Check, Circle, ListChecks, Plus, WarningCircle } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu, type MenuItem } from '@/components/kit/menu';
import type { TaskView } from '../server/views';
import { initials, isPending, type Section } from './board-state';
import { inLane } from './week-state';
import { useWorkspace } from './workspace-context';
import styles from './motion.module.css';
import { exitShell } from './motion';

// The Board and List lenses over one board state (§3d.7); the Week plan reuses `TaskCard`. Cards and rows are
// `[data-task-id]` for the FLIP in `motion.ts`, the drag handlers and the
// keyboard map in `project-workspace.tsx`. One card holds the tab stop; within
// it, Tab reaches its completion circle, its title and its menu.

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const scrollbars = '[scrollbar-width:thin] [scrollbar-color:var(--color-zinc-300)_transparent] dark:[scrollbar-color:var(--color-zinc-700)_transparent]';

/** The completion circle uses the shared timing and fades without scaling under reduced motion. */
function CompletionButton({ task, tabbable }: { task: TaskView; tabbable: boolean }) {
  const t = useTranslations('OwnerTasks');
  const { toggle, readOnly, holding } = useWorkspace();
  const done = task.completedAt !== null;
  return (
    <button
      type="button"
      tabIndex={tabbable ? 0 : -1}
      disabled={readOnly || holding.has(task.id)}
      aria-pressed={done}
      aria-label={t(done ? 'reopenTask' : 'completeTask', { title: task.title })}
      onClick={() => toggle(task.id)}
      className={`group/done relative z-10 inline-grid flex-none touch-manipulation place-items-center rounded-full text-zinc-600 disabled:cursor-default dark:text-zinc-400 size-8 max-sm:size-11 pointer-coarse:size-11 ${focusRing}`}
    >
      <Circle size={20} {...icon} className="col-start-1 row-start-1" />
      <span
        aria-hidden
        data-done={done || undefined}
        className={`${styles.done} col-start-1 row-start-1 grid size-4 place-items-center rounded-full bg-zinc-950 text-zinc-50 dark:bg-zinc-50 dark:text-zinc-950`}
      >
        <Check size={10} weight="bold" />
      </span>
      <Check size={12} {...icon} className={`col-start-1 row-start-1 opacity-0 ${done || readOnly ? '' : 'group-hover/done:opacity-100'}`} />
    </button>
  );
}

function AssigneeMark({ name }: { name: string }) {
  return (
    <span title={name} className="inline-grid size-5 flex-none place-items-center rounded-full border border-zinc-300 text-[10px] leading-none font-medium text-zinc-700 dark:border-zinc-700 dark:text-zinc-300">
      <span aria-hidden>{initials(name)}</span>
      <span className="sr-only">{name}</span>
    </span>
  );
}

function Due({ task }: { task: TaskView }) {
  const t = useTranslations('OwnerTasks');
  const { dueText } = useWorkspace();
  if (!task.dueOn) return null;
  const late = task.overdue && task.completedAt === null;
  return (
    <span className={`inline-flex items-center gap-1 text-xs tabular-nums ${late ? 'text-red-700 dark:text-red-300' : ''}`}>
      {late && <WarningCircle size={14} {...icon} />}
      {late && <span className="sr-only">{t('overdue')}</span>}
      {dueText(task)}
    </span>
  );
}

function Checklist({ task }: { task: TaskView }) {
  const t = useTranslations('OwnerTasks');
  if (task.checklistTotal === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs tabular-nums">
      <ListChecks size={14} {...icon} />
      <span className="sr-only">{t('checklistLabel')}</span>
      {task.checklistDone}/{task.checklistTotal}
    </span>
  );
}

/** A Week plan lane the card menu can move a task to: its date (null: No date) and its label. */
export type DayChoice = { day: string | null; label: string };

/**
 * The card's `⋯`: open, complete, Move to any other section and, in the Week
 * plan, to any other day of the week or No date (the touch path for moves, E4). `M` opens it.
 */
function TaskMenu({ task, tabbable, days = [] }: { task: TaskView; tabbable: boolean; days?: DayChoice[] }) {
  const t = useTranslations('OwnerTasks');
  const { sections, moveTo, toggle, taskHref, readOnly, shown } = useWorkspace();
  const items: MenuItem[] = [
    { label: t('openTask'), href: taskHref(task.id) },
    ...(readOnly ? [] : [
      { label: t(task.completedAt ? 'reopen' : 'complete'), onSelect: () => toggle(task.id) },
      // To the end of the section on that day, the same write as a drop there.
      ...days.filter(({ day }) => !inLane(task, day)).map(({ day, label }, i) => ({
        label: t('moveToDay', { day: label }),
        groupStart: i === 0,
        onSelect: () => moveTo(task.id, task.sectionId, shown(task.sectionId).filter((other) => inLane(other, day)).length, 'menu', undefined, day),
      })),
      ...sections.filter((s) => s.id !== task.sectionId).map((s, i) => ({
        label: t('moveToSection', { section: s.name }),
        groupStart: i === 0,
        onSelect: () => moveTo(task.id, s.id, shown(s.id).length, 'menu'),
      })),
    ]),
  ];
  return (
    <span
      data-task-menu
      ref={(el) => { const trigger = el?.querySelector('button'); if (trigger) trigger.tabIndex = tabbable ? 0 : -1; }}
      className={`relative z-10 flex-none [&>button]:min-h-8 [&>button]:min-w-8 max-sm:[&>button]:min-h-11 max-sm:[&>button]:min-w-11 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-11 ${tabbable ? '' : 'pointer-fine:opacity-0 max-sm:pointer-fine:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100'}`}>
      <Menu sensitive showTitle label={t('taskActions', { title: task.title })} items={items} />
    </span>
  );
}

/** "Done · Undo" for the moment a completed task holds before it leaves (E12). */
function Holding({ task }: { task: TaskView }) {
  const t = useTranslations('OwnerTasks');
  const { toggle } = useWorkspace();
  return (
    <span className="relative z-10 inline-flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-400">
      {t('completed')} ·
      <button type="button" onClick={() => toggle(task.id)} className={`rounded-sm font-medium underline decoration-accent underline-offset-4 ${focusRing}`}>{t('undo')}</button>
    </span>
  );
}

/**
 * ⌘/Ctrl-click and Shift-click on a card or row select it instead of opening
 * it; the buttons inside keep their own clicks. The returned note is
 * the "Selected" description its link points at.
 */
function useSelectable(task: TaskView) {
  const t = useTranslations('OwnerTasks');
  const { selected, select, readOnly } = useWorkspace();
  const noteId = useId();
  const on = selected.has(task.id);
  const picking = (event: MouseEvent) => !readOnly && (event.metaKey || event.ctrlKey || event.shiftKey)
    && !(event.target as HTMLElement).closest('button');
  return {
    describedBy: on ? noteId : undefined,
    note: on ? <span id={noteId} className="sr-only">{t('selection.selected')}</span> : null,
    props: {
      'data-selected': on || undefined,
      // Shift-click would otherwise select text first.
      onMouseDown: (event: MouseEvent) => { if (event.shiftKey && picking(event)) event.preventDefault(); },
      onClickCapture: (event: MouseEvent) => {
        if (!picking(event)) return;
        event.preventDefault();
        event.stopPropagation();
        select(task.id, event.shiftKey);
      },
    },
  };
}

function TitleLink({ task, tabbable, className, describedBy }: { task: TaskView; tabbable: boolean; className: string; describedBy?: string }) {
  const { taskHref } = useWorkspace();
  const done = task.completedAt !== null;
  return (
    <Link
      href={taskHref(task.id)}
      scroll={false}
      draggable={false}
      data-task-link
      tabIndex={tabbable ? 0 : -1}
      aria-describedby={describedBy}
      aria-keyshortcuts="Enter C X M Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
      className={`outline-none after:absolute after:inset-0 after:rounded-[inherit] ${done ? 'text-zinc-500 line-through decoration-zinc-500 dark:text-zinc-400 dark:decoration-zinc-400' : ''} ${className}`}
    >
      {task.title}
    </Link>
  );
}

// The accent marks selection (the surface brief's direction contract).
const selectedClass = 'data-selected:border-accent data-selected:bg-zinc-100 dark:data-selected:bg-zinc-900';
const cardDrag = 'data-dragging:border-dashed data-dragging:bg-transparent data-dragging:[&>*]:opacity-30 [&[draggable=true]]:cursor-grab';

export function TaskCard({ task, days }: { task: TaskView; days?: DayChoice[] }) {
  const { activeId, holding, dragId, canDrag, readOnly, drag } = useWorkspace();
  const tabbable = activeId === task.id;
  const held = holding.has(task.id);
  const meta = task.dueOn || task.assigneeName || task.checklistTotal > 0;
  const pick = useSelectable(task);
  return (
    <li
      {...pick.props}
      data-task-id={task.id}
      draggable={canDrag && !readOnly && !held ? true : undefined}
      data-dragging={dragId === task.id || undefined}
      onDragStart={(event) => drag.start(task.id, event)}
      onDragEnd={drag.end}
      aria-busy={isPending(task.id) || undefined}
      inert={isPending(task.id) || undefined}
      className={`group relative flex min-h-14 flex-none items-start gap-1 rounded-lg border border-zinc-300 bg-zinc-50 py-2 pr-1 pl-1.5 hover:border-zinc-400 has-[[data-task-link]:focus-visible]:outline-2 has-[[data-task-link]:focus-visible]:outline-offset-2 has-[[data-task-link]:focus-visible]:outline-accent dark:border-zinc-700 dark:bg-zinc-950 dark:hover:border-zinc-600 aria-busy:pointer-events-none ${selectedClass} ${cardDrag}`}
    >
      <CompletionButton task={task} tabbable={tabbable} />
      <div className="min-w-0 flex-1 py-1.5">
        <TitleLink task={task} tabbable={tabbable} describedBy={pick.describedBy} className="line-clamp-3 text-sm leading-5 [overflow-wrap:anywhere]" />
        {pick.note}
        {(meta || held) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-600 dark:text-zinc-400">
            {held ? <Holding task={task} /> : <>
              <Due task={task} />
              <Checklist task={task} />
              {task.assigneeName && <span className="ml-auto"><AssigneeMark name={task.assigneeName} /></span>}
            </>}
          </div>
        )}
      </div>
      {!held && <TaskMenu task={task} tabbable={tabbable} days={days} />}
    </li>
  );
}

function TaskRow({ task }: { task: TaskView }) {
  const { activeId, holding, dragId, canDrag, readOnly, drag } = useWorkspace();
  const tabbable = activeId === task.id;
  const held = holding.has(task.id);
  const pick = useSelectable(task);
  return (
    <li
      {...pick.props}
      data-task-id={task.id}
      draggable={canDrag && !readOnly && !held ? true : undefined}
      data-dragging={dragId === task.id || undefined}
      onDragStart={(event) => drag.start(task.id, event)}
      onDragEnd={drag.end}
      aria-busy={isPending(task.id) || undefined}
      inert={isPending(task.id) || undefined}
      className={`group relative flex min-h-10 items-center gap-2 border-b border-zinc-300 bg-zinc-50 pr-1 hover:bg-zinc-100/60 has-[[data-task-link]:focus-visible]:outline-2 has-[[data-task-link]:focus-visible]:-outline-offset-2 has-[[data-task-link]:focus-visible]:outline-accent dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-900/60 aria-busy:pointer-events-none ${selectedClass} ${cardDrag}`}
    >
      <CompletionButton task={task} tabbable={tabbable} />
      <TitleLink task={task} tabbable={tabbable} describedBy={pick.describedBy} className="min-w-0 flex-1 truncate py-2 text-sm" />
      {pick.note}
      {held ? <Holding task={task} /> : <>
        <span className="hidden w-40 flex-none items-center gap-2 truncate text-sm text-zinc-600 sm:flex dark:text-zinc-400">
          {task.assigneeName && <><AssigneeMark name={task.assigneeName} /><span aria-hidden className="truncate">{task.assigneeName}</span></>}
        </span>
        {task.assigneeName && <span className="sm:hidden"><AssigneeMark name={task.assigneeName} /></span>}
        <span className="flex w-28 flex-none justify-end text-zinc-600 dark:text-zinc-400"><Due task={task} /></span>
        <TaskMenu task={task} tabbable={tabbable} />
      </>}
    </li>
  );
}

/** Name, mono open count and `⋯` (rename, move, delete with a target); renaming happens in place. */
function SectionHead({ section, headingId, list }: { section: Section; headingId: string; list?: boolean }) {
  const t = useTranslations('OwnerTasks');
  const { sections, shown, renameSection, moveSection, askDeleteSection, readOnly } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const head = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const open = shown(section.id).filter((task) => task.completedAt === null).length;
  const at = sections.findIndex((s) => s.id === section.id);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name') ?? '').trim();
    if (!name || name === section.name) { exitShell(form); setEditing(false); return; }
    const failed = await renameSection(section.id, name);
    if (failed) setError(failed);
    else { if (form.isConnected) exitShell(form); setEditing(false); setError(null); }
  }

  const items: MenuItem[] = [
    { label: t('renameSection'), onSelect: () => { exitShell(head.current); setEditing(true); } },
    ...(at > 0 ? [{ label: t(list ? 'moveSectionUp' : 'moveSectionLeft'), onSelect: () => moveSection(section.id, at - 1) }] : []),
    ...(at < sections.length - 1 ? [{ label: t(list ? 'moveSectionDown' : 'moveSectionRight'), onSelect: () => moveSection(section.id, at + 1) }] : []),
    ...(sections.length > 1 ? [{ label: t('deleteSection'), groupStart: true, onSelect: () => askDeleteSection(section.id) }] : []),
  ];

  return (
    <div ref={head} className={`flex min-h-10 flex-none items-center gap-2 ${list ? 'pt-4' : 'px-1'}`}>
      {editing ? (
        <form onSubmit={save} className={`${styles.enter} flex min-w-0 flex-1 flex-col`}>
          <input
            name="name"
            defaultValue={section.name}
            maxLength={80}
            autoFocus
            aria-label={t('sectionName')}
            aria-invalid={error ? true : undefined}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); exitShell(event.currentTarget.form); setEditing(false); setError(null); } }}
            onBlur={(event) => event.currentTarget.form?.requestSubmit()}
            className="h-8 w-full rounded-md border border-zinc-500 bg-zinc-50 px-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:bg-zinc-950"
          />
          {error && <span role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</span>}
        </form>
      ) : (
        <h2 id={headingId} className={`${styles.enter} min-w-0 truncate text-sm font-medium`}>{section.name}</h2>
      )}
      {!editing && <span className="text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{open}</span>}
      {!readOnly && !editing && (
        <span className="ml-auto [&>button]:min-h-8 [&>button]:min-w-8 max-sm:[&>button]:min-h-11 max-sm:[&>button]:min-w-11 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-11">
          <Menu sensitive showTitle label={t('sectionActions', { section: section.name })} items={items} />
        </span>
      )}
    </div>
  );
}

/** A section's drop zone: the insertion line sits over it, so nothing reflows under the pointer. */
function DropList({ section, className, children, empty }: { section: Section; className: string; children: ReactNode; empty: boolean }) {
  const t = useTranslations('OwnerTasks');
  const { drag, dropAt, dragId } = useWorkspace();
  const line = dropAt?.sectionId === section.id ? dropAt.y : null;
  return (
    <ul
      onDragOver={(event) => drag.over(section.id, event)}
      onDragLeave={(event) => drag.leave(section.id, event)}
      onDrop={(event) => drag.drop(section.id, event)}
      data-drop-section={section.id}
      className={`relative ${className}`}
    >
      {children}
      {empty && (
        <li className={`grid min-h-14 place-items-center rounded-lg border border-dashed px-3 text-center text-sm text-zinc-600 dark:text-zinc-400 ${dragId ? 'border-zinc-300 dark:border-zinc-700' : 'border-transparent'}`}>
          {t('emptySection')}
        </li>
      )}
      {line !== null && <li aria-hidden className="pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-accent" style={{ top: line - 1 }} />}
    </ul>
  );
}

export function BoardView() {
  const { sections, shown, readOnly, keyOf } = useWorkspace();
  const prefix = useId();
  return (
    <div className={`flex h-full snap-x gap-3 overflow-x-auto overflow-y-hidden pb-1 ${scrollbars}`}>
      {sections.map((section) => {
        const tasks = shown(section.id);
        const headingId = `${prefix}-${section.id}`;
        return (
          <section key={section.id} aria-labelledby={headingId} className="flex min-h-0 w-66 flex-none snap-start flex-col">
            <SectionHead section={section} headingId={headingId} />
            <DropList section={section} empty={tasks.length === 0} className={`flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-px pt-1 pb-6 ${scrollbars}`}>
              {tasks.map((task) => <TaskCard key={keyOf(task.id)} task={task} />)}
            </DropList>
          </section>
        );
      })}
      {!readOnly && <AddSection className="w-66 flex-none snap-start" />}
    </div>
  );
}

export function ListView() {
  const { sections, shown, readOnly, keyOf } = useWorkspace();
  const prefix = useId();
  return (
    <div className={`h-full overflow-y-auto pb-6 ${scrollbars}`}>
      {sections.map((section) => {
        const tasks = shown(section.id);
        const headingId = `${prefix}-${section.id}`;
        return (
          <section key={section.id} aria-labelledby={headingId}>
            <SectionHead section={section} headingId={headingId} list />
            <DropList section={section} empty={tasks.length === 0} className="border-t border-zinc-300 dark:border-zinc-700">
              {tasks.map((task) => <TaskRow key={keyOf(task.id)} task={task} />)}
            </DropList>
          </section>
        );
      })}
      {!readOnly && <AddSection className="mt-4 max-w-66" />}
    </div>
  );
}

function AddSection({ className }: { className: string }) {
  const t = useTranslations('OwnerTasks');
  const { addSection, sections } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (sections.length >= 20) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name') ?? '').trim();
    if (!name) { exitShell(form); setAdding(false); return; }
    setBusy(true);
    const failed = await addSection(name);
    setBusy(false);
    if (failed) setError(failed);
    else { if (form.isConnected) exitShell(form); form.reset(); setError(null); setAdding(false); }
  }

  return (
    <div className={className}>
      {adding ? (
        <form onSubmit={submit} className={`${styles.enter} pt-1`}>
          <input
            name="name"
            maxLength={80}
            autoFocus
            disabled={busy}
            aria-label={t('sectionName')}
            placeholder={t('sectionNamePlaceholder')}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); exitShell(event.currentTarget.form); setAdding(false); setError(null); } }}
            className="h-9 w-full rounded-md border border-zinc-500 bg-zinc-50 px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950"
          />
          {error && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</p>}
        </form>
      ) : (
        <button
          type="button"
          onClick={(event) => { exitShell(event.currentTarget); setAdding(true); }}
          className={`${styles.enter} inline-flex min-h-11 w-full items-center gap-2 rounded-md px-1 text-sm text-zinc-600 hover:text-zinc-950 sm:min-h-10 dark:text-zinc-400 dark:hover:text-zinc-50 ${focusRing}`}
        >
          <Plus size={16} {...icon} />
          {t('addSection')}
        </button>
      )}
    </div>
  );
}
