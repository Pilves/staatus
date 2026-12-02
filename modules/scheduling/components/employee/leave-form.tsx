'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { moveFocusOn } from '@/components/kit/move-on';
import {
  buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit,
} from '../../../../components/kit/form-kit';

const types = ['holiday', 'sick', 'unpaid', 'other'] as const;

const alertClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';
const statusClass = 'text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300';

/**
 * The smallest leaf that needs browser state: the page around it stays a
 * server component. §4.4 wants the label above the input, the error inline
 * below the form and a confirmation that names what was submitted.
 *
 * `inPanel`: once a request exists the form lives in a panel, which closes on
 * success; the new row in the list is the confirmation.
 *
 * `employeeId`: an owner or manager records leave for that person from the
 * person page, with their own endpoint and copy; it is saved approved.
 */
export function LeaveForm({ inPanel = false, employeeId }: { inPanel?: boolean; employeeId?: string }) {
  const t = useTranslations(employeeId ? 'OwnerLeaveRecord' : 'EmployeeLeave');
  const panel = usePanel();
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const [type, setType] = useState<string>(types[0]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState<string | null>(null);
  const submitting = useRef(false);
  const markSaved = usePanelDirty(inPanel && (type !== types[0] || startDate !== '' || endDate !== '' || note !== ''));
  const setPanelPending = usePanelPending();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    if (inPanel) setPanelPending(true);
    const summary = `${t(`type_${type}`)} · ${startDate} – ${endDate}`;
    try {
      const endpoint = employeeId ? `/api/owner/employees/${encodeURIComponent(employeeId)}/leave` : '/api/employee/leave';
      await send(endpoint, { type, startDate, endDate, note: note || null }, 'request', () => {
        markSaved();
        setSubmitted(summary);
        setStartDate('');
        setEndDate('');
        setNote('');
        if (inPanel) panel.close();
      });
    } finally {
      submitting.current = false;
      if (inPanel) setPanelPending(false);
    }
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {/* The panel is too narrow for three columns. */}
      <div className={inPanel ? 'space-y-5' : 'space-y-5 sm:grid sm:grid-cols-3 sm:gap-5 sm:space-y-0'}>
        <div className="space-y-2">
          <label htmlFor={`${id}-type`} className={labelClass}>{t('type')}</label>
          <select
            id={`${id}-type`}
            required
            disabled={pending}
            value={type}
            onChange={(event) => { setType(event.target.value); clear(); }}
            className={selectClass}
          >
            {types.map((value) => <option key={value} value={value}>{t(`type_${value}`)}</option>)}
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-start`} className={labelClass}>{t('startDate')}</label>
          <input
            id={`${id}-start`}
            type="date"
            required
            disabled={pending}
            value={startDate}
            onChange={(event) => { setStartDate(event.target.value); clear(); }}
            className={fieldClass}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-end`} className={labelClass}>{t('endDate')}</label>
          <input
            id={`${id}-end`}
            type="date"
            required
            disabled={pending}
            value={endDate}
            min={startDate || undefined}
            aria-describedby={`${id}-end-help`}
            onChange={(event) => { setEndDate(event.target.value); clear(); }}
            className={fieldClass}
          />
          <p id={`${id}-end-help`} className={helpClass}>{t('endDateHelp')}</p>
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-note`} className={labelClass}>{t(type === 'other' ? 'noteRequired' : 'note')}</label>
        <textarea
          id={`${id}-note`}
          rows={3}
          maxLength={1000}
          required={type === 'other'}
          disabled={pending}
          value={note}
          aria-describedby={`${id}-note-help`}
          onChange={(event) => { setNote(event.target.value); clear(); }}
          className={fieldClass}
        />
        <p id={`${id}-note-help`} className={helpClass}>{t(type === 'other' ? 'noteHelpOther' : 'noteHelp')}</p>
      </div>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className={alertClass}>{t(error)}</p>}
      {saved && !pending && (
        <p ref={feedback} tabIndex={-1} role="status" className={statusClass}>
          {t('created')} {submitted}
        </p>
      )}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className={`${buttonClass} [-webkit-tap-highlight-color:transparent]`}>
        {t(pending ? 'saving' : 'submit')}
      </button>
    </form>
  );
}

/**
 * Withdraws one request, after asking: the row is gone once it is done, so
 * a stray tap would be silent. Approved leave stops blocking the schedule
 * with it, and its question says so.
 */
export function CancelLeaveButton({ leaveRequestId, approved = false }: { leaveRequestId: string; approved?: boolean }) {
  const t = useTranslations('EmployeeLeave');
  const { pending, saved, error, feedback, sendDelete } = useFormSubmit();
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const done = saved && !pending;
  // The refresh removes this row: focus moves on, and the one status node
  // still announces the outcome.
  const withdraw = () => void sendDelete(`/api/employee/leave/${leaveRequestId}`, () => { if (root.current) moveFocusOn(root.current); });

  return (
    <div ref={root} className="space-y-3">
      {error && <p ref={feedback} tabIndex={-1} role="alert" className={alertClass}>{t(error)}</p>}
      <p role="status" className={done ? statusClass : 'sr-only'}>{pending ? t('saving') : done ? t('cancelled') : ''}</p>
      {done ? null : asking ? (
        <div role="group" aria-labelledby={`${leaveRequestId}-confirm`} className="space-y-3">
          <p id={`${leaveRequestId}-confirm`} className="text-sm font-medium">{t(approved ? 'confirmWithdraw' : 'confirmWithdrawPending')}</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending} onClick={withdraw}
              className={`${secondaryButtonClass} [-webkit-tap-highlight-color:transparent]`}>
              {t(pending ? 'saving' : 'cancel')}
            </button>
            <button type="button" disabled={pending} autoFocus onClick={() => setAsking(false)}
              className={`${secondaryButtonClass} [-webkit-tap-highlight-color:transparent]`}>
              {t('keep')}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={pending}
          className={`${secondaryButtonClass} [-webkit-tap-highlight-color:transparent]`}
          onClick={() => setAsking(true)}
        >
          {t(pending ? 'saving' : 'cancel')}
        </button>
      )}
    </div>
  );
}
