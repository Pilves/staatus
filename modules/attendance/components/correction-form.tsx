'use client';

import { useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty } from '@/components/kit/panel';
import {
  buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit,
} from '@/components/kit/form-kit';
import { fromLocal } from '@/modules/scheduling/rules/zoned';
import { MotionSurface, useDelayedPending } from './motion';

/**
 * The manager's three writes against `attendance.time_entry`, each one an
 * audited correction (T&A design §2 "Manager"): add an entry that was never
 * clocked, fix the clocks of one that was, and void one that should not count.
 * Every form carries a required reason, because the audit row it appends
 * answers "why" or it answers nothing.
 *
 * `datetime-local` gives a wall-clock string with no zone, and the browser's
 * own zone is not the tenant's. `fromLocal` — the same pure conversion the
 * availability template and the reports use — turns it into the instant that
 * wall time names *in the tenant's zone*, so a manager on holiday abroad
 * cannot silently shift a working-time record by their own offset.
 */

/** `YYYY-MM-DDTHH:mm` in the tenant's zone → the instant it names there. */
function instantFor(value: string, timeZone: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  return fromLocal(match[1], Number(match[2]) * 60 + Number(match[3]), timeZone).toISOString();
}

function Feedback({ form }: { form: ReturnType<typeof useFormSubmit> }) {
  const t = useTranslations('OwnerAttendance');
  return (
    <>
      {form.error && (
        <MotionSurface><p ref={form.feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(form.error)}
        </p></MotionSurface>
      )}
      <p role="status" className="sr-only">{form.pending ? t('saving') : ''}</p>
    </>
  );
}

function Reason({ id, value, onChange, disabled, compact = false }: {
  id: string; value: string; onChange: (value: string) => void; disabled: boolean; compact?: boolean;
}) {
  const t = useTranslations('OwnerAttendance');
  return (
    <div className="space-y-2">
      <label className={labelClass} htmlFor={id}>{t('reason')}</label>
      <textarea
        id={id} name="reason" required maxLength={500} rows={2} disabled={disabled}
        value={value} onChange={(event) => onChange(event.target.value)}
        className={fieldClass} placeholder={compact ? t('reasonPlaceholder') : undefined} aria-describedby={compact ? undefined : `${id}-help`}
      />
      {!compact && <p id={`${id}-help`} className={helpClass}>{t('reasonHelp')}</p>}
    </div>
  );
}

/**
 * One entry, corrected inside the row's panel: its clocks
 * and a reason, then Save — "Save and next" when another row follows, which
 * moves the panel on — or Void with the same reason. `clockedIn`/`clockedOut`
 * arrive as wall-clock strings already formatted in the tenant's zone by the
 * page, so the inputs open on the times the row printed.
 */
export function EntryEditor({ entryId, clockedIn, clockedOut, timeZone, voidable, nextHref }: {
  entryId: string;
  clockedIn: string;
  clockedOut: string | null;
  timeZone: string;
  /** False for an open entry: the schema ties `open` to a null clock-out, so it is corrected closed first. */
  voidable: boolean;
  /** The next row's panel; null on the last row. */
  nextHref: string | null;
}) {
  const t = useTranslations('OwnerAttendance');
  const router = useRouter();
  const panel = usePanel();
  const form = useFormSubmit();
  const [start, setStart] = useState(clockedIn);
  const [end, setEnd] = useState(clockedOut ?? '');
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState({ start: clockedIn, end: clockedOut ?? '', reason: '' });
  const changed = start !== saved.start || end !== saved.end || reason !== saved.reason;
  const markSaved = usePanelDirty(changed);
  const showPending = useDelayedPending(form.pending);
  const done = () => {
    setSaved({ start, end, reason });
    markSaved();
    if (!panel.confirmDiscard()) return;
    if (nextHref) router.replace(nextHref, { scroll: false });
    else panel.close();
  };

  const correct = () => {
    const clockedInAt = instantFor(start, timeZone);
    const clockedOutAt = end === '' ? null : instantFor(end, timeZone);
    if (!clockedInAt || (end !== '' && !clockedOutAt)) return;
    void form.send(`/api/owner/attendance/entries/${entryId}`, {
      clockedInAt, ...(clockedOutAt ? { clockedOutAt } : {}), reason,
    }, 'entry', done);
  };

  // A void is a working-time record leaving the count, so it asks first (the
  // shift panel's delete pattern); Cancel is the safe focus.
  const [confirmingVoid, setConfirmingVoid] = useState(false);
  const cancelVoid = useRef<HTMLButtonElement>(null);
  const voidButton = useRef<HTMLButtonElement>(null);

  const askVoid = (event: MouseEvent<HTMLButtonElement>) => {
    // The reason is required for a void too; the browser says so on the field.
    const field = event.currentTarget.form?.elements.namedItem('reason') as HTMLTextAreaElement | null;
    if (field && !field.reportValidity()) return;
    flushSync(() => setConfirmingVoid(true));
    cancelVoid.current?.focus();
  };

  const voidEntry = () => {
    void form.send(`/api/owner/attendance/entries/${entryId}/void`, { reason }, 'entry', done);
  };

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); correct(); }}>
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid gap-4">
        <div className="space-y-2">
          <label className={labelClass} htmlFor={`in-${entryId}`}>{t('start')}</label>
          <input id={`in-${entryId}`} type="datetime-local" required disabled={form.pending}
            value={start} onChange={(event) => setStart(event.target.value)} className={fieldClass} />
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor={`out-${entryId}`}>{t('end')}</label>
          <input id={`out-${entryId}`} type="datetime-local" disabled={form.pending}
            value={end} onChange={(event) => setEnd(event.target.value)} className={fieldClass} />
        </div>
      </div>
      <Reason id={`reason-${entryId}`} value={reason} onChange={setReason} disabled={form.pending} />
      <Feedback form={form} />
      {confirmingVoid
        ? (
          <MotionSurface key="confirm"><div role="group" aria-labelledby={`void-${entryId}-question`} className="space-y-3">
            <p id={`void-${entryId}-question`} className="text-sm leading-6 font-medium">{t('voidQuestion')}</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={form.pending} className={`${secondaryButtonClass} text-red-700 dark:text-red-300`} onClick={voidEntry}>
                {t(showPending ? 'saving' : 'voidConfirm')}
              </button>
              <button ref={cancelVoid} type="button" disabled={form.pending} className={secondaryButtonClass} onClick={() => { flushSync(() => setConfirmingVoid(false)); voidButton.current?.focus(); }}>
                {t('cancel')}
              </button>
            </div>
          </div></MotionSurface>
        )
        : (
          <MotionSurface key="actions"><div className="flex flex-wrap gap-3">
            {(changed || form.pending) && <MotionSurface><button type="submit" disabled={form.pending} aria-busy={form.pending} className={buttonClass}>
              {t(showPending ? 'saving' : nextHref ? 'saveAndNext' : 'save')}
            </button></MotionSurface>}
            {voidable && (
              <button ref={voidButton} type="button" disabled={form.pending} className={secondaryButtonClass} onClick={askVoid}>
                {t('void')}
              </button>
            )}
          </div></MotionSurface>
        )}
    </form>
  );
}

/**
 * An entry a manager writes by hand, for work nobody clocked. The times open
 * on the day being viewed so the common case — "they worked, the phone was in
 * a locker" — is two fields and a reason.
 */
export function AddEntryForm({ employees, locations, timeZone, date, preset }: {
  employees: { id: string; name: string }[];
  locations: { id: string; name: string }[];
  timeZone: string;
  /** The day view's date, `YYYY-MM-DD` in the tenant's zone. */
  date: string;
  /** From a "no clock-in" row: who, where and the rostered wall-clock times, so only the reason is left. */
  preset?: { employeeId: string; locationId: string; start: string; end: string };
}) {
  const t = useTranslations('OwnerAttendance');
  const panel = usePanel();
  const form = useFormSubmit();
  const showPending = useDelayedPending(form.pending);
  const [employeeId, setEmployeeId] = useState(preset?.employeeId ?? '');
  const [locationId, setLocationId] = useState(preset?.locationId ?? locations[0]?.id ?? '');
  const [start, setStart] = useState(preset?.start ?? `${date}T09:00`);
  const [end, setEnd] = useState(preset?.end ?? `${date}T17:00`);
  const [reason, setReason] = useState('');
  usePanelDirty(employeeId !== (preset?.employeeId ?? '')
    || locationId !== (preset?.locationId ?? locations[0]?.id ?? '')
    || start !== (preset?.start ?? `${date}T09:00`) || end !== (preset?.end ?? `${date}T17:00`) || reason !== '');

  const submit = () => {
    const clockedInAt = instantFor(start, timeZone);
    const clockedOutAt = instantFor(end, timeZone);
    if (!clockedInAt || !clockedOutAt) return;
    void form.send('/api/owner/attendance/entries', {
      employeeId, locationId, clockedInAt, clockedOutAt, reason,
    }, 'entry', () => { setReason(''); panel.close(); });
  };

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid gap-4">
        {!preset && (<div className="space-y-2">
          <label className={labelClass} htmlFor="add-employee">{t('employee')}</label>
          <select id="add-employee" required disabled={form.pending} value={employeeId}
            onChange={(event) => setEmployeeId(event.target.value)} className={selectClass}>
            <option value="">{t('choose')}</option>
            {employees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </div>)}
        {!preset && locations.length > 1 && (<div className="space-y-2">
          <label className={labelClass} htmlFor="add-location">{t('location')}</label>
          <select id="add-location" required disabled={form.pending} value={locationId}
            onChange={(event) => setLocationId(event.target.value)} className={selectClass}>
            {locations.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
          </select>
        </div>)}
        <div className="space-y-2">
          <label className={labelClass} htmlFor="add-in">{t('start')}</label>
          <input id="add-in" type="datetime-local" required disabled={form.pending}
            value={start} onChange={(event) => setStart(event.target.value)} className={fieldClass} />
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor="add-out">{t('end')}</label>
          <input id="add-out" type="datetime-local" required disabled={form.pending}
            value={end} onChange={(event) => setEnd(event.target.value)} className={fieldClass} />
        </div>
      </div>
      <Reason compact id="add-reason" value={reason} onChange={setReason} disabled={form.pending} />
      {form.saved && !form.pending && (
        <MotionSurface><p ref={form.feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">
          {t('entryAdded')}
        </p></MotionSurface>
      )}
      <Feedback form={form} />
      <button type="submit" disabled={form.pending} aria-busy={form.pending} className={buttonClass}>
        {t(showPending ? 'saving' : 'addEntry')}
      </button>
    </form>
  );
}
