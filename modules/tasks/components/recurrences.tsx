'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useLocale, useTranslations } from 'next-intl';
import {
  buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass,
  useFormSubmit,
} from '@/components/kit/form-kit';
import type { RecurrenceView } from '@/modules/tasks/server/recurrences';
import { DelayedLabel } from './delayed-label';
import { MotionFeedback } from './motion-feedback';
import { exitShell } from './motion';
import styles from './motion.module.css';
import { ALL_WEEKDAYS, weekdayName } from './recurrence-days';

type Option = { id: string; name: string };
type Person = { employeeId: string; name: string };

const CHECKLIST_MAX = 50;
const errorClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';
const statusClass = 'text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300';

/**
 * The refusal as a sentence (§3d.4 "Refusals"). `useFormSubmit` folds the Tasks
 * codes it does not know into "unavailable", so the code is read from the body.
 */
function useRefusal() {
  const t = useTranslations('OwnerTaskRecurrences');
  return (error: string | null, detail: Record<string, unknown> | null) => {
    const code = typeof detail?.error === 'string' ? detail.error : null;
    if (code === 'assignee_not_eligible') return t('errorAssignee');
    if (code === 'project_archived') return t('errorArchived');
    if (code === 'module_disabled') return t('errorUnavailable');
    if (error === 'invalidRequest') return t('errorInvalid');
    if (error === 'notFound') return t('errorGone');
    if (error === 'forbidden') return t('errorForbidden');
    if (error === 'unauthorized') return t('errorUnauthorized');
    return t('errorUnavailable');
  };
}

/** The create form stays open while its existing pending guard disables Close. */
export function NewRecurrence(props: { projectId: string; sections: Option[]; people: Person[]; today: string }) {
  const t = useTranslations('OwnerTaskRecurrences');
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  return (
    <>
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {!open && <button ref={trigger} type="button" disabled={!ready} className={buttonClass} onClick={() => {
        flushSync(() => setOpen(true));
        content.current?.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
      }}>{t('create')}</button>}
      <div ref={content} hidden={!open} className={open ? styles.enter : undefined}>
        <RecurrenceForm {...props} onClose={() => {
          exitShell(content.current);
          flushSync(() => setOpen(false));
          trigger.current?.focus();
        }} />
      </div>
    </>
  );
}

/**
 * Creates a recurring task, or edits one when `recurrence` is given. Days start
 * as every day and the first section is preselected: the common case, a daily
 * opening checklist, is a name and a list away.
 */
export function RecurrenceForm({ projectId, sections, people, today, recurrence, onClose }: {
  projectId: string;
  sections: Option[];
  people: Person[];
  today: string;
  recurrence?: RecurrenceView;
  onClose?: () => void;
}) {
  const t = useTranslations('OwnerTaskRecurrences');
  const locale = useLocale();
  const id = useId();
  const refusal = useRefusal();
  const { pending, saved, error, errorDetail, feedback, send, clear } = useFormSubmit();
  const [title, setTitle] = useState(recurrence?.title ?? '');
  const [sectionId, setSectionId] = useState(recurrence?.sectionId ?? sections[0]?.id ?? '');
  const [days, setDays] = useState<number[]>(recurrence?.weekdays ?? ALL_WEEKDAYS);
  const [dueTime, setDueTime] = useState(recurrence?.dueTime ?? '');
  const [assignee, setAssignee] = useState(recurrence?.assigneeEmployeeId ?? '');
  const [checklist, setChecklist] = useState(recurrence?.checklist.join('\n') ?? '');
  const [notes, setNotes] = useState(recurrence?.notes ?? '');
  const [startsOn, setStartsOn] = useState(recurrence?.startsOn ?? today);
  const [endsOn, setEndsOn] = useState(recurrence?.endsOn ?? '');
  const [generated, setGenerated] = useState(0);
  const items = checklist.split('\n').map((line) => line.trim()).filter(Boolean);
  // A person no longer eligible stays selectable on an edit until it is changed.
  const options = recurrence?.assigneeEmployeeId && !people.some((p) => p.employeeId === recurrence.assigneeEmployeeId)
    ? [...people, { employeeId: recurrence.assigneeEmployeeId, name: recurrence.assigneeName ?? '' }] : people;
  const change = <T,>(set: (value: T) => void) => (value: T) => { set(value); clear(); };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = {
      sectionId, title, weekdays: days, checklist: items, notes,
      dueTime: dueTime || null, assigneeEmployeeId: assignee || null, startsOn, endsOn: endsOn || null,
    };
    if (recurrence) {
      await send(`/api/owner/tasks/recurrences/${recurrence.id}`, body, 'recurrence', undefined, 'PATCH');
      return;
    }
    await send(`/api/owner/tasks/projects/${projectId}/recurrences`, body, null, (result) => {
      setGenerated(Number((result as { generated?: number } | null)?.generated ?? 0));
      setTitle(''); setChecklist(''); setNotes(''); setDueTime(''); setAssignee(''); setEndsOn('');
    });
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="max-w-3xl space-y-6">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid gap-x-4 gap-y-6 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <label htmlFor={`${id}-title`} className={labelClass}>{t('titleLabel')}</label>
          <input id={`${id}-title`} name="title" required maxLength={200} disabled={pending} value={title}
            placeholder={t('titlePlaceholder')} onChange={(e) => change(setTitle)(e.target.value)} className={fieldClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-section`} className={labelClass}>{t('section')}</label>
          <select id={`${id}-section`} name="section" required disabled={pending} value={sectionId}
            onChange={(e) => change(setSectionId)(e.target.value)} className={selectClass}>
            {sections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-time`} className={labelClass}>{t('dueTime')}</label>
          <input id={`${id}-time`} type="time" name="dueTime" disabled={pending} value={dueTime} aria-describedby={`${id}-time-help`}
            onChange={(e) => change(setDueTime)(e.target.value)} className={`${fieldClass} tabular-nums`} />
          <p id={`${id}-time-help`} className={helpClass}>{t('dueTimeHelp')}</p>
        </div>
      </div>

      <fieldset disabled={pending} className="space-y-2">
        <legend className={labelClass}>{t('days')}</legend>
        <div className="flex flex-wrap gap-x-6">
          {ALL_WEEKDAYS.map((weekday) => (
            <label key={weekday} className={checkboxLabelClass}>
              <input type="checkbox" name="weekdays" value={weekday} checked={days.includes(weekday)} className={checkboxClass}
                onChange={(e) => change(setDays)(e.target.checked
                  ? [...days, weekday].sort((a, b) => a - b) : days.filter((day) => day !== weekday))} />
              {weekdayName(locale, weekday, 'long')}
            </label>
          ))}
        </div>
        {days.length === 0 && <p className={helpClass}>{t('daysNone')}</p>}
      </fieldset>

      <div className="grid gap-x-4 gap-y-6 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <label htmlFor={`${id}-assignee`} className={labelClass}>{t('assignee')}</label>
          <select id={`${id}-assignee`} name="assignee" disabled={pending} value={assignee} aria-describedby={`${id}-assignee-help`}
            onChange={(e) => change(setAssignee)(e.target.value)} className={selectClass}>
            <option value="">{t('nobody')}</option>
            {options.map((person) => <option key={person.employeeId} value={person.employeeId}>{person.name}</option>)}
          </select>
          <p id={`${id}-assignee-help`} className={helpClass}>{t('assigneeHelp')}</p>
        </div>
        <div className="space-y-2 sm:col-span-2">
          <label htmlFor={`${id}-checklist`} className={labelClass}>{t('checklist')}</label>
          <textarea id={`${id}-checklist`} name="checklist" rows={4} disabled={pending} value={checklist}
            aria-describedby={`${id}-checklist-help`} onChange={(e) => change(setChecklist)(e.target.value)} className={fieldClass} />
          <p id={`${id}-checklist-help`} className={helpClass}>{t('checklistHelp', { count: items.length, max: CHECKLIST_MAX })}</p>
        </div>
        <div className="space-y-2 sm:col-span-2">
          <label htmlFor={`${id}-notes`} className={labelClass}>{t('notes')}</label>
          <textarea id={`${id}-notes`} name="notes" rows={2} maxLength={5000} disabled={pending} value={notes}
            onChange={(e) => change(setNotes)(e.target.value)} className={fieldClass} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-starts`} className={labelClass}>{t('startsOn')}</label>
          <input id={`${id}-starts`} type="date" name="startsOn" required disabled={pending} value={startsOn}
            onChange={(e) => change(setStartsOn)(e.target.value)} className={`${fieldClass} tabular-nums`} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-ends`} className={labelClass}>{t('endsOn')}</label>
          <input id={`${id}-ends`} type="date" name="endsOn" min={startsOn} disabled={pending} value={endsOn}
            onChange={(e) => change(setEndsOn)(e.target.value)} className={`${fieldClass} tabular-nums`} />
        </div>
      </div>

      {error && <MotionFeedback key={error} paragraphRef={feedback} role="alert" className={errorClass}>{refusal(error, errorDetail)}</MotionFeedback>}
      {saved && !pending && (
        <MotionFeedback paragraphRef={feedback} role="status" className={statusClass}>
          {recurrence ? t('saved') : t('created', { count: generated })}
        </MotionFeedback>
      )}
      <p role="status" className="sr-only">{pending ? t(recurrence ? 'saving' : 'creating') : ''}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>
          {pending ? <DelayedLabel normal={t(recurrence ? 'save' : 'create')} pending={t(recurrence ? 'saving' : 'creating')} /> : t(recurrence ? 'save' : 'create')}
        </button>
        {onClose && <button type="button" disabled={pending} onClick={onClose} className={secondaryButtonClass}>{t('close')}</button>}
      </div>
    </form>
  );
}

/**
 * One recurrence's controls: edit in place, pause or resume, and delete after
 * a confirmation that says the tasks already created stay.
 */
export function RecurrenceActions({ projectId, sections, people, today, recurrence }: {
  projectId: string;
  sections: Option[];
  people: Person[];
  today: string;
  recurrence: RecurrenceView;
}) {
  const t = useTranslations('OwnerTaskRecurrences');
  const id = useId();
  const refusal = useRefusal();
  const { pending, error, errorDetail, feedback, send, sendDelete } = useFormSubmit();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const actions = useRef<HTMLDetailsElement>(null);
  const actionsSummary = useRef<HTMLElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const name = recurrence.title;

  return (
    <div className="mt-4 space-y-4">
      <details ref={actions} className={styles.recurrenceActions}>
        <summary ref={actionsSummary} className="min-h-11 w-fit cursor-pointer content-center text-sm underline underline-offset-4">{t('actionsLabel', { name })}</summary>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={pending} aria-expanded={editing} aria-controls={`${id}-edit`}
          onClick={() => { if (editing) exitShell(document.getElementById(`${id}-edit`)); setEditing((open) => !open); }} aria-label={t('editLabel', { name })} className={secondaryButtonClass}>
          {t('edit')}
        </button>
        <button type="button" disabled={pending}
          aria-label={t(recurrence.paused ? 'resumeLabel' : 'pauseLabel', { name })}
          onClick={() => void send(`/api/owner/tasks/recurrences/${recurrence.id}/pause`, { paused: !recurrence.paused }, 'recurrence')}
          className={secondaryButtonClass}>
          {t(recurrence.paused ? 'resume' : 'pause')}
        </button>
        {!confirming && (
          <button ref={deleteButton} type="button" disabled={pending} aria-label={t('deleteLabel', { name })}
            onClick={(event) => { exitShell(event.currentTarget); flushSync(() => setConfirming(true)); keepButton.current?.focus(); }} className={`${styles.enter} ${secondaryButtonClass}`}>
            {t('delete')}
          </button>
        )}
      </div>
      </details>
      {confirming && (
        <div role="group" aria-labelledby={`${id}-confirm`} className={`${styles.enter} space-y-3`}>
          <p id={`${id}-confirm`} className="text-sm leading-6">{t('deleteConfirm', { name })}</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending} onClick={() => void sendDelete(`/api/owner/tasks/recurrences/${recurrence.id}`)}
              className={secondaryButtonClass}>
              {pending ? <DelayedLabel normal={t('confirmDelete')} pending={t('deleting')} /> : t('confirmDelete')}
            </button>
            <button ref={keepButton} type="button" disabled={pending} onClick={(event) => { exitShell(event.currentTarget.closest('[role=group]')); flushSync(() => setConfirming(false)); (actions.current?.open ? deleteButton.current : actionsSummary.current)?.focus(); }} className={secondaryButtonClass}>
              {t('keep')}
            </button>
          </div>
        </div>
      )}
      {error && <MotionFeedback key={error} paragraphRef={feedback} role="alert" className={errorClass}>{refusal(error, errorDetail)}</MotionFeedback>}
      {editing && (
        <div id={`${id}-edit`} className={`${styles.enter} border-t border-zinc-300 pt-6 dark:border-zinc-700`}>
          <RecurrenceForm projectId={projectId} sections={sections} people={people} today={today}
            recurrence={recurrence} onClose={() => { exitShell(document.getElementById(`${id}-edit`)); setEditing(false); }} />
        </div>
      )}
    </div>
  );
}
