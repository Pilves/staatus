'use client';

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, CalendarBlank, Check, FloppyDisk, Trash, UserSwitch, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { useSheetMotion } from '@/components/kit/native/use-sheet-motion';
import { useRequestsStage } from '@/components/kit/native/requests-stage';
import { buttonClass, fieldClass, labelClass, secondaryButtonClass } from '@/components/kit/form-styles';
import type { Section } from './board-state';
import styles from './motion.module.css';

/** `updateTasks` takes at most this many ids (§3d.3 "Batch writes"). */
export const BULK_LIMIT = 100;

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const action = `inline-flex h-11 min-w-11 flex-none touch-manipulation items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-zinc-200 disabled:opacity-60 sm:h-8 sm:min-w-0 dark:hover:bg-zinc-800 ${focusRing}`;
const labeledButton = 'inline-flex items-center justify-center gap-2 sm:flex-none sm:whitespace-nowrap';
const setSurfaceInert = (dialog: HTMLDialogElement | null, inert: boolean) => {
  const surface = dialog?.querySelector<HTMLElement>('.native-sheet-surface');
  if (surface) surface.inert = inert;
};
const dialogClass = 'native-surface native-sheet native-driven m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-y-auto border border-zinc-300 p-0 text-zinc-950 backdrop:bg-zinc-950/40 sm:m-auto sm:max-w-lg dark:border-zinc-700 dark:text-zinc-50';

/**
 * The bulk bar in the dock's place while tasks are selected (§3d.7): assign,
 * due, move, complete and delete for the whole selection, each one write. Esc
 * or × clears the selection; delete asks first and has no undo (E10).
 */
export function SelectionBar(props: {
  count: number;
  sections: Section[];
  people: { employeeId: string; name: string }[];
  busy: boolean;
  status: ReactNode;
  onAssign: (employeeId: string | null) => void;
  onDue: (dueOn: string | null) => void;
  onMove: (sectionId: string) => void;
  onComplete: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const t = useTranslations('OwnerTasks');
  const id = useId();
  const due = useRef<HTMLDialogElement>(null);
  const remove = useRef<HTMLDialogElement>(null);
  const [dueOpen, setDueOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  useRequestsStage(dueOpen || removeOpen);
  const dueDrag = useSheetMotion(due, dueOpen, () => { setSurfaceInert(due.current, true); due.current?.close(); setDueOpen(false); return true; });
  const removeDrag = useSheetMotion(remove, removeOpen, () => { setSurfaceInert(remove.current, true); remove.current?.close(); setRemoveOpen(false); return true; });
  useLayoutEffect(() => {
    for (const [element, open] of [[due.current, dueOpen], [remove.current, removeOpen]] as const) {
      if (open && element?.open) element.style.setProperty('--native-sheet-exit-height', `${element.offsetHeight}px`);
    }
  }, [dueOpen, removeOpen]);
  const { count } = props;
  const over = count > BULK_LIMIT;

  return (
    <div
      role="group"
      aria-label={t('selection.label')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || (event.target as HTMLElement).closest('dialog, [popover]')) return;
        event.preventDefault();
        props.onClear();
      }}
      className="grid min-h-16 flex-none grid-cols-[minmax(0,1fr)_minmax(0,45rem)_minmax(0,1fr)] items-center border-t border-zinc-300 py-2 xl:gap-x-6 dark:border-zinc-700"
    >
      <div className="min-w-0 max-xl:hidden">{props.status}</div>
      <div className="col-start-2 flex flex-col gap-1">
        <div className="xl:hidden">{props.status}</div>
        <div className={`${styles.enter} flex min-h-12 min-w-0 items-center gap-1 overflow-x-auto rounded-lg border border-accent bg-zinc-50 pr-1 pl-3 dark:bg-zinc-950`}>
          <span className="mr-2 flex-none whitespace-nowrap text-sm font-medium tabular-nums">{t('selection.count', { count })}</span>
          {/* Not disabled while a write is out: that would drop focus from the trigger; the workspace ignores a second action meanwhile. */}
          <fieldset disabled={over} aria-busy={props.busy || undefined} className="contents">
            <Menu
              label={t('selection.assign')}
              trigger={<><UserSwitch size={18} {...icon} />{t('selection.assign')}</>}
              triggerClassName={action}
              items={[
                { label: t('selection.nobody'), onSelect: () => props.onAssign(null) },
                ...props.people.map((person, index) => ({ label: person.name, groupStart: index === 0, onSelect: () => props.onAssign(person.employeeId) })),
              ]}
            />
            <button type="button" onClick={() => { setSurfaceInert(due.current, false); due.current?.showModal(); setDueOpen(true); }} className={action}><CalendarBlank size={18} {...icon} />{t('selection.due')}</button>
            <Menu
              label={t('selection.move')}
              trigger={<><ArrowRight size={18} {...icon} />{t('selection.move')}</>}
              triggerClassName={action}
              items={props.sections.map((section) => ({ label: t('moveToSection', { section: section.name }), onSelect: () => props.onMove(section.id) }))}
            />
            <button type="button" onClick={props.onComplete} className={action}><Check size={18} {...icon} />{t('selection.complete')}</button>
            <button type="button" onClick={() => { setSurfaceInert(remove.current, false); remove.current?.showModal(); setRemoveOpen(true); remove.current?.querySelector<HTMLButtonElement>('[value="cancel"]')?.focus(); }} className={`${action} text-red-700 dark:text-red-300`}><Trash size={18} {...icon} />{t('selection.delete')}</button>
          </fieldset>
          <button
            type="button"
            onClick={props.onClear}
            aria-label={t('selection.clear')}
            title={t('selection.clear')}
            aria-keyshortcuts="Escape"
            className={`ml-auto inline-grid size-11 flex-none place-items-center rounded-md text-zinc-600 sm:size-8 dark:text-zinc-400 ${focusRing}`}
          >
            <X size={16} {...icon} />
          </button>
        </div>
        {over && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t('draftBatchLimit', { count: BULK_LIMIT })}</p>}
      </div>

      <dialog ref={due} aria-labelledby={`${id}-due`} onCancel={(event) => { setSurfaceInert(event.currentTarget, true); setDueOpen(false); }} onClose={(event) => { if (!event.currentTarget.open) setDueOpen(false); }} className={dialogClass}>
        <div inert={!dueOpen} className="native-sheet-surface">
        <div aria-hidden data-native-handle {...dueDrag} className="native-sheet-handle flex h-11 items-center justify-center sm:hidden"><span className="h-1.5 w-10 rounded-[var(--native-radius-sheet)] bg-zinc-300 dark:bg-zinc-700" /></div>
        <form
          method="dialog"
          className="px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 sm:pt-6"
          onSubmit={(event) => {
            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            const value = String(new FormData(event.currentTarget).get('dueOn') ?? '');
            if (submitter?.value === 'clear') props.onDue(null);
            else if (submitter?.value === 'set' && value) props.onDue(value);
            setSurfaceInert(due.current, true);
            setDueOpen(false);
          }}
        >
          <h2 id={`${id}-due`} className="text-base font-medium">{t('selection.dueTitle', { count })}</h2>
          <label htmlFor={`${id}-date`} className={`${labelClass} mt-4`}>{t('selection.dueDate')}</label>
          <input id={`${id}-date`} name="dueOn" type="date" className={`${fieldClass} mt-2`} />
          <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse sm:flex-wrap">
            <button type="submit" value="set" className={`${buttonClass} ${labeledButton}`}><FloppyDisk size={18} {...icon} />{t('selection.dueSet')}</button>
            <button type="submit" value="clear" className={`${secondaryButtonClass} sm:flex-none sm:whitespace-nowrap`}>{t('selection.dueClear')}</button>
            <button type="submit" value="cancel" className={`${secondaryButtonClass} ${labeledButton}`}><X size={18} {...icon} />{t('cancel')}</button>
          </div>
        </form>
        </div>
      </dialog>

      <dialog ref={remove} aria-labelledby={`${id}-delete`} onCancel={(event) => { setSurfaceInert(event.currentTarget, true); setRemoveOpen(false); }} onClose={(event) => { if (!event.currentTarget.open) setRemoveOpen(false); }} className={dialogClass}>
        <div inert={!removeOpen} className="native-sheet-surface">
        <div aria-hidden data-native-handle {...removeDrag} className="native-sheet-handle flex h-11 items-center justify-center sm:hidden"><span className="h-1.5 w-10 rounded-[var(--native-radius-sheet)] bg-zinc-300 dark:bg-zinc-700" /></div>
        <form className="px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 sm:pt-6" method="dialog" onSubmit={(event) => {
          if (((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'delete') props.onDelete();
          setSurfaceInert(remove.current, true);
          setRemoveOpen(false);
        }}>
          <h2 id={`${id}-delete`} className="text-base font-medium text-balance">{t('selection.deleteQuestion', { count })}</h2>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse sm:flex-wrap">
            <button type="submit" value="delete" className={`min-h-11 w-full touch-manipulation rounded-md bg-red-700 px-5 py-2 text-base font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-red-700 sm:w-auto ${labeledButton}`}><Trash size={18} {...icon} />{t('selection.deleteConfirm', { count })}</button>
            <button type="submit" value="cancel" className={`${secondaryButtonClass} ${labeledButton}`}><X size={18} {...icon} />{t('cancel')}</button>
          </div>
        </form>
        </div>
      </dialog>
    </div>
  );
}
