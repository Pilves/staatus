'use client';

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Panel, usePanel, usePanelDirty } from '@/components/kit/panel';
import {
  buttonClass, checkboxClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass,
} from '@/components/kit/form-styles';
import { TimeInput } from '@/components/kit/time-input';
import type { AssigneeOption } from '../server/assignees';
import type { AttachmentView } from '../server/attachments';
import type { ChecklistItemView } from '../server/checklist';
import type { EventView } from '../server/events';
import type { SectionOrder } from '../server/order';
import type { TaskView } from '../server/views';
import type { Section } from './board-state';
import { call, latestRead } from './call';
import { TaskAttachments } from './task-attachments';
import { TaskFeed } from './task-panel-feed';

// The task panel of §3d.7 on `?task=<id>`: every field, the assignee's shift
// that day, notes, checklist, files, the feed and a comment box; J/K step to
// the next or previous task of the board. Each write goes to its own task
// route and is followed by one read of the task, so the feed shows the change
// event the server recorded; the board adopts the task (`onTask`). The files
// section shows the same read and rereads through it after an upload or removal.

type Detail = { task: TaskView; checklist: ChecklistItemView[]; events: EventView[]; attachments: AttachmentView[]; sections: Section[] };
export type PanelField = 'assignee' | 'due';

export function TaskPanel(props: {
  tasks: TaskView[];
  projectId: string;
  /** The page's eligible people, unranked; a dated task ranks them for its day. */
  assignees: AssigneeOption[];
  timeZone: string;
  readOnly: boolean;
  /** The field `A` or `D` opened the panel on (E10), for that task only. */
  focus: { id: string; field: PanelField } | null;
  onFocused: () => void;
  onTask: (task: TaskView, order?: SectionOrder[]) => void;
  /** The URL of the task `step` places away in the board's reading order, or null at either end. */
  stepHref: (id: string, step: 1 | -1) => string | null;
}) {
  const t = useTranslations('OwnerTasks');
  const id = useSearchParams().get('task');
  const title = props.tasks.find((task) => task.id === id)?.title ?? t('taskMissingTitle');
  return (
    <Panel title={title} param="task" paramValue={id ?? '-'}>
      {id && <TaskBody key={id} id={id} {...props} focus={props.focus?.id === id ? props.focus.field : null} />}
    </Panel>
  );
}

function TaskBody({ id, projectId, assignees, timeZone, readOnly, focus, onFocused, onTask, stepHref }: Omit<Parameters<typeof TaskPanel>[0], 'tasks' | 'focus'> & {
  id: string;
  focus: PanelField | null;
}) {
  const t = useTranslations('OwnerTasks');
  const p = useTranslations('OwnerTasks.panel');
  const router = useRouter();
  const { confirmDiscard } = usePanel();
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [missing, setMissing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [asking, setAsking] = useState<AssigneeOption | null>(null);
  const [ranked, setRanked] = useState<{ dueOn: string; people: AssigneeOption[] } | null>(null);

  const reason = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.service_unavailable'));
  const task = detail?.task ?? null;
  const savedNotes = task?.notes ?? '';
  const titleDirty = task !== null && titleDraft !== null && titleDraft.trim() !== '' && titleDraft.trim() !== task.title;
  const notesDirty = notesDraft !== null && notesDraft !== savedNotes;
  usePanelDirty(titleDirty || notesDirty || comment.trim() !== '');

  // The board adopts every task read here; a ref, so a new callback each render does not reread.
  const adopt = useRef(onTask);
  useEffect(() => { adopt.current = onTask; });
  const apply = useCallback((result: Detail | { error: string }) => {
    // A failed reread keeps what is shown; only a first read that fails says so.
    if ('error' in result) { setMissing(true); return; }
    setDetail(result);
    adopt.current(result.task);
  }, []);
  // Writes that finish close together reread out of order: only the newest read is
  // applied, and none once the panel has moved to another task or closed.
  const [reads] = useState(latestRead);
  const load = useCallback(
    () => reads.read<Detail>(`/api/owner/tasks/${id}`).then((result) => { if (result) apply(result); }),
    [reads, id, apply],
  );
  useEffect(() => { void load(); return reads.stop; }, [reads, load]);
  /** An upload or removal shows at once, then the task is read again like any other write. */
  const files = useCallback((change: (list: AttachmentView[]) => AttachmentView[]) => {
    setDetail((now) => now && { ...now, attachments: change(now.attachments) });
    void load();
  }, [load]);

  // The assignee's shift that day (§3d.3 "Shift awareness"): a dated task ranks the people for its day.
  const dueOn = task?.dueOn ?? null;
  useEffect(() => {
    if (!dueOn) return;
    let live = true;
    void call<{ assignees: AssigneeOption[] }>(`/api/owner/tasks/projects/${projectId}/assignees?${new URLSearchParams({ dueOn })}`, 'GET')
      .then((result) => { if (live && !('error' in result)) setRanked({ dueOn, people: result.assignees }); });
    return () => { live = false; };
  }, [dueOn, projectId]);
  const isRanked = dueOn !== null && ranked?.dueOn === dueOn;
  const people = isRanked ? ranked.people : assignees;

  // `A` and `D` on the board open the panel on that field once it is here.
  const focused = useRef(false);
  const focusTarget = useEffectEvent(() => {
    if (!focus || focused.current) return;
    focused.current = true;
    document.getElementById(`${uid}-${focus}`)?.focus();
    onFocused();
  });
  useEffect(() => { if (detail) focusTarget(); }, [detail]);

  // J/K anywhere in the open panel but a field: the panel is modal, so the board is never the target.
  const step = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || (event.key !== 'j' && event.key !== 'k')) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    // Only while this panel is the one dialog open, not the discard question or an image.
    const dialog = root.current?.closest('dialog');
    if (!dialog || document.querySelectorAll('dialog[open]').length !== 1 || !dialog.open) return;
    const href = stepHref(id, event.key === 'j' ? 1 : -1);
    if (!href) return;
    event.preventDefault();
    const go = () => router.replace(href, { scroll: false });
    if (confirmDiscard(go)) go();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => step(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /** One write; a refusal is said in the panel and the task is read again, so nothing shown is stale. */
  async function write<T extends object>(path: string, method: string, body?: unknown): Promise<T | null> {
    setProblem(null);
    const result = await call<T>(path, method, body);
    if ('error' in result) {
      setProblem(p('refused', { reason: reason(result.error) }));
      await load();
      return null;
    }
    return result;
  }

  async function patch(change: Partial<Pick<TaskView, 'title' | 'notes' | 'assigneeEmployeeId' | 'dueOn' | 'dueTime' | 'sectionId'>>) {
    const result = await write<{ task: TaskView; order: SectionOrder[] }>(`/api/owner/tasks/${id}`, 'PATCH', change);
    if (!result) return false;
    onTask(result.task, result.order);
    await load();
    return true;
  }

  async function checklist(path: string, method: string, body?: unknown, then?: () => void) {
    const result = await write<{ checklist: ChecklistItemView[] }>(path, method, body);
    if (!result) return;
    setDetail((now) => now && { ...now, checklist: result.checklist });
    then?.();
    await load();
  }

  if (missing && !detail) return <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('taskMissing')}</p>;
  if (!detail || !task) return <p role="status" className={helpClass}>{p('loading')}</p>;

  const done = task.completedAt !== null;
  const mine = people.find((person) => person.employeeId === task.assigneeEmployeeId);
  const shiftLine = !isRanked || !mine ? null
    : mine.shift ? p('onShift', mine.shift)
    : mine.off ? p('offThatDay')
    : p('elsewhere');
  const optionLabel = (person: AssigneeOption) => (person.shift ? p('shiftOption', { name: person.name, ...person.shift })
    : person.off ? p('offOption', { name: person.name }) : person.name);

  async function saveTitle() {
    if (titleDraft === null) return;
    const value = titleDraft.trim();
    if (!titleDirty) { setTitleDraft(null); return; }
    setDetail((now) => now && { ...now, task: { ...now.task, title: value } });
    setTitleDraft(null);
    await patch({ title: value });
  }

  async function saveNotes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (notesDraft === null) return;
    const value = notesDraft;
    setDetail((now) => now && { ...now, task: { ...now.task, notes: value.trim() === '' ? null : value } });
    setNotesDraft(null);
    await patch({ notes: value });
  }

  function saveDue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const date = String(form.get('dueOn') ?? '');
    const time = String(form.get('dueTime') ?? '').trim();
    void patch(date ? { dueOn: date, dueTime: time || null } : { dueOn: null });
  }

  async function addItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text') ?? '').trim();
    if (!text) return;
    await checklist(`/api/owner/tasks/${id}/checklist`, 'POST', { text }, () => form.reset());
  }

  function tick(item: ChecklistItemView, value: boolean) {
    setDetail((now) => now && {
      ...now, checklist: now.checklist.map((other) => (other.id === item.id ? { ...other, doneAt: value ? new Date().toISOString() : null } : other)),
    });
    void checklist(`/api/owner/tasks/checklist/${item.id}/done`, 'POST', { done: value });
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = comment.trim();
    if (!body || sending) return;
    setSending(true);
    const result = await write<{ event: EventView }>(`/api/owner/tasks/${id}/comments`, 'POST', { body });
    setSending(false);
    if (!result) return;
    setComment('');
    setDetail((now) => now && { ...now, events: [...now.events, result.event] });
    await load();
  }

  async function complete() {
    const result = await write<{ task: TaskView }>(`/api/owner/tasks/${id}/complete`, 'POST', { completed: !done });
    if (!result) return;
    onTask(result.task);
    await load();
  }

  const itemsDone = detail.checklist.filter((item) => item.doneAt !== null).length;
  const sectionClass = 'mt-6';

  return (
    <div ref={root}>
      <button
        type="button"
        onClick={() => void complete()}
        disabled={readOnly}
        aria-pressed={done}
        className={`${secondaryButtonClass} inline-flex items-center gap-2`}
      >
        <CheckCircle size={18} weight={done ? 'fill' : 'regular'} {...icon} />
        {done ? t('reopen') : t('complete')}
      </button>
      {problem && <p role="alert" className="mt-3 text-sm leading-6 text-red-700 dark:text-red-300">{problem}</p>}

      <fieldset disabled={readOnly} className="contents">
        <div className={sectionClass}>
          <label htmlFor={`${uid}-title`} className={labelClass}>{p('title')}</label>
          <input
            id={`${uid}-title`}
            value={titleDraft ?? task.title}
            maxLength={200}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={() => void saveTitle()}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void saveTitle(); } }}
            className={`${fieldClass} mt-2`}
          />
        </div>

        <div className={sectionClass}>
          <label htmlFor={`${uid}-assignee`} className={labelClass}>{p('assignee')}</label>
          <select
            id={`${uid}-assignee`}
            value={task.assigneeEmployeeId ?? ''}
            onChange={(event) => {
              const chosen = event.target.value || null;
              const person = people.find((other) => other.employeeId === chosen);
              setAsking(null);
              if (person?.off) { setAsking(person); return; }
              void patch({ assigneeEmployeeId: chosen });
            }}
            className={`${selectClass} mt-2`}
          >
            <option value="">{p('nobody')}</option>
            {task.assigneeEmployeeId && !mine && <option value={task.assigneeEmployeeId}>{task.assigneeName}</option>}
            {people.map((person) => <option key={person.employeeId} value={person.employeeId}>{optionLabel(person)}</option>)}
          </select>
          {shiftLine && <p className={`${helpClass} mt-1`}>{shiftLine}</p>}
          {asking && (
            <div role="alertdialog" aria-labelledby={`${uid}-asking`} className="mt-2 rounded-md border border-zinc-300 p-3 dark:border-zinc-700">
              <p id={`${uid}-asking`} className="text-sm leading-6">{p('confirmOff', { name: asking.name })}</p>
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={() => { const chosen = asking.employeeId; setAsking(null); void patch({ assigneeEmployeeId: chosen }); }} className={secondaryButtonClass}>
                  {p('assignAnyway')}
                </button>
                <button type="button" onClick={() => setAsking(null)} className={secondaryButtonClass}>{t('cancel')}</button>
              </div>
            </div>
          )}
        </div>

        <form key={`${task.dueOn}-${task.dueTime}`} onSubmit={saveDue} className={`${sectionClass} grid grid-cols-[1fr_7rem] gap-x-3 gap-y-2`}>
          <label htmlFor={`${uid}-due`} className={labelClass}>{p('due')}</label>
          <label htmlFor={`${uid}-time`} className={labelClass}>{p('dueTime')}</label>
          <input id={`${uid}-due`} name="dueOn" type="date" defaultValue={task.dueOn ?? ''} className={fieldClass} />
          <TimeInput id={`${uid}-time`} name="dueTime" defaultValue={task.dueTime ?? ''} className={fieldClass} />
          <div className="col-span-2 flex flex-wrap gap-2">
            <button type="submit" className={secondaryButtonClass}>{p('saveDue')}</button>
            {task.dueOn && <button type="button" onClick={() => void patch({ dueOn: null })} className={secondaryButtonClass}>{p('clearDue')}</button>}
          </div>
        </form>

        <div className={sectionClass}>
          <label htmlFor={`${uid}-section`} className={labelClass}>{p('section')}</label>
          <select id={`${uid}-section`} value={task.sectionId} onChange={(event) => void patch({ sectionId: event.target.value })} className={`${selectClass} mt-2`}>
            {detail.sections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
          </select>
        </div>

        <form onSubmit={(event) => void saveNotes(event)} className={sectionClass}>
          <label htmlFor={`${uid}-notes`} className={labelClass}>{p('notes')}</label>
          <textarea
            id={`${uid}-notes`}
            value={notesDraft ?? savedNotes}
            maxLength={5000}
            rows={4}
            onChange={(event) => setNotesDraft(event.target.value)}
            className={`${fieldClass} mt-2`}
          />
          {notesDirty && <button type="submit" className={`${secondaryButtonClass} mt-2`}>{p('saveNotes')}</button>}
        </form>

        <section aria-labelledby={`${uid}-checklist`} className={sectionClass}>
          <h3 id={`${uid}-checklist`} className="flex items-baseline justify-between gap-4 text-sm font-medium">
            {p('checklist')}
            {detail.checklist.length > 0 && (
              <span className="text-xs font-normal text-zinc-600 tabular-nums dark:text-zinc-400">
                {p('checklistProgress', { done: itemsDone, total: detail.checklist.length })}
              </span>
            )}
          </h3>
          {detail.checklist.length > 0 && (
            <ul className="mt-2">
              {detail.checklist.map((item) => (
                <li key={item.id} className="flex items-center gap-1">
                  <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer touch-manipulation items-center gap-3 text-sm">
                    <input type="checkbox" checked={item.doneAt !== null} onChange={(event) => tick(item, event.target.checked)} className={checkboxClass} />
                    <span className={`[overflow-wrap:anywhere] ${item.doneAt ? 'text-zinc-500 line-through dark:text-zinc-400' : ''}`}>{item.text}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void checklist(`/api/owner/tasks/checklist/${item.id}`, 'DELETE')}
                    className="inline-flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-md text-zinc-600 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:text-zinc-400 dark:hover:text-zinc-50"
                  >
                    <X size={16} {...icon} />
                    <span className="sr-only">{p('removeItem', { text: item.text })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={(event) => void addItem(event)} className="mt-2 flex gap-2">
            <label htmlFor={`${uid}-item`} className="sr-only">{p('addItem')}</label>
            <input id={`${uid}-item`} name="text" maxLength={200} placeholder={p('addItem')} className={fieldClass} />
            <button type="submit" className={secondaryButtonClass}>{p('addItemButton')}</button>
          </form>
        </section>
      </fieldset>

      <TaskAttachments taskId={task.id} files={detail.attachments} readOnly={readOnly} onFiles={files} />

      <section aria-labelledby={`${uid}-activity`} className={sectionClass}>
        <h3 id={`${uid}-activity`} className="text-sm font-medium">{p('activity')}</h3>
        <TaskFeed events={detail.events} timeZone={timeZone} />
        {!readOnly && (
          <form onSubmit={(event) => void send(event)} aria-busy={sending || undefined} className="mt-4">
            <label htmlFor={`${uid}-comment`} className={labelClass}>{p('comment')}</label>
            <textarea
              id={`${uid}-comment`}
              value={comment}
              maxLength={2000}
              rows={3}
              onChange={(event) => setComment(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              className={`${fieldClass} mt-2`}
            />
            <button type="submit" disabled={sending || comment.trim() === ''} className={`${buttonClass} mt-2`}>{p('send')}</button>
          </form>
        )}
      </section>
    </div>
  );
}
