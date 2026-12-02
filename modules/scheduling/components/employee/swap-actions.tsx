'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { useRequestsStage } from '@/components/kit/native/requests-stage';
import { moveFocusOn } from '@/components/kit/move-on';
import styles from './employee-actions.module.css';
import { useDelayedPending } from './use-delayed-pending';
import {
  buttonClass, fieldClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit,
} from '../../../../components/kit/form-kit';

/** Move focus only if the successful action still owns it. */
function useCompletionFocus(root: React.RefObject<HTMLDivElement | null>, rowStays = false) {
  const owned = useRef(false);
  useEffect(() => {
    const track = (event: Event) => {
      if (event.type === 'focusin' && event.target === document.body) return;
      owned.current = Boolean(root.current?.contains(event.target as Node));
    };
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('focusin', track, true);
    return () => { document.removeEventListener('pointerdown', track, true); document.removeEventListener('focusin', track, true); };
  }, [root]);
  return () => {
    const node = root.current;
    if (!node || !document.hasFocus() || !(node.contains(document.activeElement) || (owned.current && document.activeElement === document.body))) return;
    const dialog = node.closest('dialog[open]');
    if (dialog) dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    else if (node.closest('li')) moveFocusOn(node, rowStays);
    else node.closest('details')?.querySelector<HTMLElement>('summary')?.focus();
  };
}

const infoChip = 'inline-flex max-w-full rounded-[var(--native-radius-small)] bg-zinc-100 px-3 py-1 text-xs leading-5 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200';

const statusClass = 'text-sm leading-6 text-zinc-700 dark:text-zinc-300';

/**
 * The only browser state on the employee swap screen: one offer form and one
 * button per request. Everything else is rendered on the server.
 */
export type SwapOption = { id: string; label: string };

/**
 * Shift labels are formatted on the server, where the tenant's zone is known.
 * `initialShiftId` comes from the home's "Offer" link (`?offer=<id>`).
 * `colleagues` holds, per shift, only those who can take it, in the server's
 * order; with nobody, Offer to keeps only the offer to anyone.
 */
export function OfferShiftForm({ shifts, colleagues, initialShiftId = '', inPanel = false }: {
  shifts: SwapOption[];
  colleagues: Record<string, SwapOption[]>;
  initialShiftId?: string;
  inPanel?: boolean;
}) {
  useRequestsStage(inPanel);
  const t = useTranslations('EmployeeSwaps');
  const panel = usePanel();
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const showPending = useDelayedPending(pending);
  // An offer to anyone can go at once to an available colleague (ADR 0058).
  const [taken, setTaken] = useState(false);
  const [shiftId, setShiftId] = useState(initialShiftId);
  const [targetEmployeeId, setTargetEmployeeId] = useState('');
  const [note, setNote] = useState('');
  const target = useRef<HTMLSelectElement>(null);
  const [initialShift] = useState(initialShiftId);
  const submitting = useRef(false);
  const markSaved = usePanelDirty(inPanel && (shiftId !== initialShift || targetEmployeeId !== '' || note !== ''));
  const takers = colleagues[shiftId] ?? [];
  const setPanelPending = usePanelPending();

  // Arriving with the shift chosen, the next question is who to offer it to;
  // focusing it also brings the form into view below the lists.
  useEffect(() => {
    if (initialShiftId) target.current?.focus();
  }, [initialShiftId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    if (inPanel) setPanelPending(true);
    try {
      await send(
        '/api/employee/swaps',
        { shiftId, targetEmployeeId: targetEmployeeId || null, note: note || null },
        'swap',
        (record) => {
          setTaken((record as { status?: unknown }).status === 'approved');
          markSaved();
          setShiftId(''); setTargetEmployeeId(''); setNote('');
          if (inPanel) panel.close();
        },
      );
    } finally {
      submitting.current = false;
      if (inPanel) setPanelPending(false);
    }
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="max-w-md space-y-2">
        <label htmlFor={`${id}-shift`} className={labelClass}>{t('offerShift')}</label>
        <select id={`${id}-shift`} required disabled={pending} value={shiftId} aria-describedby={`${id}-shift-help`}
          onChange={(event) => {
            const next = event.target.value;
            setShiftId(next);
            // Who can take one shift may not take another.
            if (!(colleagues[next] ?? []).some((person) => person.id === targetEmployeeId)) setTargetEmployeeId('');
            clear();
          }} className={selectClass}>
          <option value="">{t('selectShift')}</option>
          {shifts.map((shift) => <option key={shift.id} value={shift.id}>{shift.label}</option>)}
        </select>
        <p id={`${id}-shift-help`} className={infoChip}>{t('description')}</p>
      </div>
      <div className="max-w-md space-y-2">
        <label htmlFor={`${id}-target`} className={labelClass}>{t('offerTo')}</label>
        <select ref={target} id={`${id}-target`} disabled={pending} value={targetEmployeeId} aria-describedby={`${id}-target-help`}
          onChange={(event) => { setTargetEmployeeId(event.target.value); clear(); }} className={selectClass}>
          <option value="">{t('anyColleague')}</option>
          {takers.map((person) => <option key={person.id} value={person.id}>{person.label}</option>)}
        </select>
        <p id={`${id}-target-help`} className={infoChip}>{t(!shiftId ? 'takersChooseShift' : takers.length > 0 ? 'takersListed' : 'takersNone')}</p>
      </div>
      <div className="max-w-md space-y-2">
        <label htmlFor={`${id}-note`} className={labelClass}>{t('note')}</label>
        <textarea
          id={`${id}-note`}
          rows={3}
          maxLength={500}
          disabled={pending}
          value={note}
          aria-describedby={`${id}-note-help`}
          placeholder={t('noteHelp')}
          onChange={(event) => { setNote(event.target.value); clear(); }}
          className={fieldClass}
        />
        <p id={`${id}-note-help`} className="sr-only">{t('noteHelp')}</p>
      </div>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(taken ? 'offeredTaken' : 'offered')}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className={`${buttonClass} ${styles.action} [-webkit-tap-highlight-color:transparent]`}>{t(showPending ? 'saving' : 'offer')}</button>
    </form>
  );
}

/** The colleague's half of a swap: accept it, or decline and end it. */
export function SwapResponse({ swapId, canDecline, shiftLabel, fromName }: { swapId: string; canDecline: boolean; shiftLabel: string; fromName: string }) {
  const t = useTranslations('EmployeeSwaps');
  const { pending, saved, error, feedback, send } = useFormSubmit();
  const showPending = useDelayedPending(pending);
  const root = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<'accept' | 'decline' | null>(null);
  const done = saved && !pending;

  // The status line is one node from Saving… to done, so the outcome is
  // announced while focus has moved on: the refresh removes this row.
  return (
    <div ref={root} className="space-y-3">
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      <p role="status" className={done ? statusClass : 'sr-only'}>{pending ? t('saving') : done ? t('answered') : ''}</p>
      {!done && (
        <div className="space-y-2">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('needsManagerApproval')}</p>
          <div className="flex flex-wrap gap-3">
          {(canDecline ? ['accept', 'decline'] as const : ['accept'] as const).map((decision) => (
            <button key={decision} type="button" disabled={pending} aria-busy={pending && chosen === decision} className={`${secondaryButtonClass} ${styles.action} [-webkit-tap-highlight-color:transparent]`}
              aria-label={t('respondAction', { action: t(showPending && chosen === decision ? 'saving' : decision), shift: shiftLabel, person: fromName })}
              onClick={() => { setChosen(decision); void send(`/api/employee/swaps/${swapId}`, { decision }, 'swap', () => { if (root.current) moveFocusOn(root.current); }); }}>
              {t(showPending && chosen === decision ? 'saving' : decision)}
            </button>
          ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The requester takes their own undecided offer or claim back (§3.8). Not
 * destructive — nothing was assigned and the record stays `cancelled` — so it
 * does not ask a second time, the same as the accept and decline buttons.
 */
export function SwapWithdraw({ swapId, context }: { swapId: string; context: string }) {
  const t = useTranslations('EmployeeSwaps');
  const root = useRef<HTMLDivElement>(null);
  const { pending, saved, error, feedback, sendDelete } = useFormSubmit();
  const moveFocus = useCompletionFocus(root);
  const showPending = useDelayedPending(pending);
  const done = saved && !pending;

  return (
    <div ref={root} className="space-y-3">
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      <p role="status" className={done ? statusClass : 'sr-only'}>{pending ? t('saving') : done ? t('withdrawn') : ''}</p>
      {!done && (
        <button type="button" disabled={pending} aria-label={`${t(showPending ? 'saving' : 'withdraw')} · ${context}`} className={`${secondaryButtonClass} ${styles.action} [-webkit-tap-highlight-color:transparent]`}
          onClick={() => void sendDelete(`/api/employee/swaps/${swapId}`, moveFocus)}>
          {t(showPending ? 'saving' : 'withdraw')}
        </button>
      )}
    </div>
  );
}

/**
 * One tap to claim an open shift (§4.4). A manager decides, unless the claim
 * of an employee came back already approved (ADR 0055).
 */
export function ClaimButton({ shiftId, context }: { shiftId: string; context: string }) {
  const t = useTranslations('EmployeeSwaps');
  const root = useRef<HTMLDivElement>(null);
  const { pending, saved, error, feedback, send } = useFormSubmit();
  const [approved, setApproved] = useState(false);
  const moveFocus = useCompletionFocus(root, true);
  const showPending = useDelayedPending(pending);
  const done = saved && !pending;

  // A claimed shift keeps its row ("Awaiting approval"), so the section stays.
  return (
    <div ref={root} className="space-y-3">
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      <p role="status" className={done ? statusClass : 'sr-only'}>{pending ? t('saving') : done ? t(approved ? 'claimedApproved' : 'claimed') : ''}</p>
      {!done && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('claimHoursNote')}</p>}
      {!done && (
        <button type="button" disabled={pending} aria-label={`${t(showPending ? 'saving' : 'claim')} · ${context}`} className={`${secondaryButtonClass} ${styles.action} [-webkit-tap-highlight-color:transparent]`}
          onClick={() => void send('/api/employee/open-shifts', { shiftId }, 'swap', (record) => {
            setApproved((record as { status?: unknown }).status === 'approved');
            moveFocus();
          })}>
          {t(showPending ? 'saving' : 'claim')}
        </button>
      )}
    </div>
  );
}
