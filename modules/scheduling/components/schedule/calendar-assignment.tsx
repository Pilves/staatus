'use client';

import { useDelayedFeedback } from './use-delayed-feedback';
import { TimeInput } from '@/components/kit/time-input';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { fieldClass, selectClass } from '@/components/kit/form-kit';
import styles from './calendar-workspace.module.css';
import type { prepareCalendarDay } from '../../server/calendar-edit';
import type { GridShift } from '../../server/grid';
import { openingChoices } from '../../server/opening-choices';
import type { DraftWarning } from '../../server/draft';
import type { ShiftPrecheck } from '../../server/precheck-read';
import { newShiftHours, roleShiftHours, type StaffingWindow } from '../../server/new-shift-hours';
import { AssignPicker, type PickerPerson } from './assign-picker';
type Prepared = Extract<Awaited<ReturnType<typeof prepareCalendarDay>>, { grid: unknown }>;
/** An opening on this day, or hours of the manager's own choosing. */
type Position = { roleId: string; start: string; end: string; shiftId?: string; demand?: boolean };
type Checked = { position: Position; precheck: ShiftPrecheck; startsAt: number; endsAt: number };
const positionOf = (shift: GridShift): Position => ({
  roleId: shift.roleId, start: shift.startTime, end: shift.endTime, ...(shift.staffingDemand ? { demand: true } : { shiftId: shift.id }),
});

/**
 * Merely choosing a day never prepares it. Assignment is the first write.
 * The opening or hours chosen here feed the shared person picker:
 * a role-row opening has nobody yet, so the picker opens on it at once; a
 * person's own cell saves a clean choice straight away and opens the picker on
 * them only when the rules check finds something to confirm.
 */
export function CalendarAssignment({ venue, date, employeeId, shifts, peers, people, roles, roleId, windows, onBusy, onAssigned, onDetails }: {
  venue: string; date: string; employeeId?: string; shifts: GridShift[];
  /** The rest of the day's period, for hours this period and clashes; empty on an unplanned day. */
  peers: GridShift[];
  people: PickerPerson[]; roles: { id: string; name: string }[]; roleId: string;
  windows: StaffingWindow[];
  onBusy: (busy: boolean) => void; onAssigned: (name: string, warnings: DraftWarning[], result: unknown) => void;
  onDetails: (shift: GridShift, prepared: Prepared, person: string) => void;
}) {
  const t = useTranslations('CalendarDirectAssignment');
  const calendar = useTranslations('ScheduleCalendar');
  const [creating, setCreating] = useState(shifts.length === 0);
  const [hours, setHours] = useState(() => newShiftHours(windows, date, roleId));
  const hoursEdited = useRef(false);
  const [pending, setPending] = useState(false);
  const pendingFeedback = useDelayedFeedback(pending);
  const [error, setError] = useState('');
  const [details, setDetails] = useState<{ prepared: Prepared; person: string } | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const checkingFeedback = useDelayedFeedback(!employeeId && !checked && !error);
  const [refused, setRefused] = useState<DraftWarning[] | null>(null);
  const lock = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // The picker focuses its own confirmation; otherwise focus follows the view.
      if (!employeeId || root.current?.contains(document.activeElement)) return;
      root.current?.querySelector<HTMLElement>(checked ? 'select' : 'button[data-assignment-choice]:not(:disabled), button[type=submit]:not(:disabled)')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [employeeId, creating, checked]);
  const selected = people.find(p => p.id === employeeId);
  const choices = openingChoices(shifts.filter(s => !selected || selected.roleIds.includes(s.roleId)));

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setPending(true); setError(''); setDetails(null);
    try { await task(); } catch { setError('error'); }
    finally { lock.current = false; setPending(false); }
  }
  /** Saves, or answers with the rules a refusal names for the picker to confirm. */
  async function save(person: string, position: Position, acknowledge: DraftWarning[]): Promise<DraftWarning[] | null> {
    // One write: the day's draft, the position and the assignment, or nothing,
    // so a refusal leaves no draft or stray opening behind.
    onBusy(true);
    try {
      const response = await fetch('/api/owner/calendar/assignment', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue, date, employeeId: person, ...position, acknowledge }),
      });
      const body = await response.json() as { error?: string; prepared?: Prepared; warnings?: DraftWarning[] };
      if (response.ok) { onAssigned(people.find(p => p.id === person)?.name ?? '', body.warnings ?? [], body); return null; }
      // A rule break is the picker's question, not an error.
      if (body.error === 'candidate_unavailable' && body.warnings?.length) return body.warnings;
      if (body.prepared?.shiftId) setDetails({ prepared: body.prepared, person });
      setError(['shift_in_past', 'shift_already_filled', 'shift_overlap', 'review_stale'].includes(body.error ?? '') ? body.error! : 'error');
      return null;
    } finally { onBusy(false); }
  }
  // The rules check runs before the first save and writes nothing, not even a
  // draft for a day that has none.
  async function choose(position: Position) {
    await run(async () => {
      const query = new URLSearchParams({ venue, date, roleId: position.roleId, start: position.start, end: position.end });
      const response = await fetch(`/api/owner/calendar/assignment?${query}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('check');
      const found: Checked = { position, ...await response.json() as Omit<Checked, 'position'> };
      let rules = employeeId ? found.precheck.rules[employeeId] : undefined;
      if (employeeId && rules?.length === 0 && !found.precheck.results[employeeId]) {
        rules = await save(employeeId, position, []) ?? undefined;
        if (!rules) return;
      }
      setRefused(rules?.length ? rules : null);
      setChecked(found);
    });
  }
  // A role-row opening has nobody chosen yet: its picker opens at once.
  useEffect(() => { if (!employeeId && choices[0]) void choose(positionOf(choices[0].shift)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const detailShift = details?.prepared.grid.weeks.flatMap(w => w.days.flatMap(d => d.shifts)).find(s => s.id === details.prepared.shiftId);
  // The day dialog's count for this opening, so the two agree.
  const open = checked && choices.find(({ shift }) => shift.roleId === checked.position.roleId
    && shift.startTime === checked.position.start && shift.endTime === checked.position.end)?.count;
  return <div ref={root} aria-busy={pending} onKeyDown={event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>('button[data-assignment-choice]:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault(); buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus();
  }}>
    {error && <p role="alert" className="py-2 text-sm text-red-700 dark:text-red-300">{t(error)}</p>}
    {details && detailShift && <button type="button" disabled={pending} className="py-2 text-sm underline" onClick={() => onDetails(detailShift, details.prepared, details.person)}>{t('details')}</button>}
    {checked ? <>
      <p className="pb-3 text-sm">
        {roles.find(r => r.id === checked.position.roleId)?.name}{' · '}
        <span className="whitespace-nowrap font-mono">{checked.position.start}–{checked.position.end}{checked.position.end <= checked.position.start ? ' +1' : ''}</span>
        {open != null && <>{' · '}<span>{calendar('open', { count: open })}</span></>}
      </p>
      <AssignPicker
        key={JSON.stringify(checked.position)}
        employees={people}
        locationId={venue}
        shift={{ roleId: checked.position.roleId, startsAt: checked.startsAt, endsAt: checked.endsAt, employeeId: null, isOpen: true }}
        peers={peers}
        check={checked.precheck}
        initial={employeeId ?? ''}
        pending={pending}
        refused={refused}
        onAssign={(person, acknowledge) => void run(async () => setRefused(await save(person, checked.position, acknowledge)))}
        onCancel={() => setRefused(null)}
      />
      {employeeId && <button type="button" disabled={pending} className={styles.secondaryAction} onClick={() => { setChecked(null); setRefused(null); setError(''); }}>{t('backToOpenings')}</button>}
    </> : employeeId ? <>
      <div className={styles.assignmentChoices}>{!creating && choices.map(({ shift, count }) => <button data-assignment-choice key={shift.id} type="button" disabled={pending}
        onClick={() => choose(positionOf(shift))}
        className={styles.assignmentChoice}>
        <span className="block w-full"><span className="block">{shift.roleName}</span>
          <span className="mt-1 flex items-baseline justify-between gap-3"><span className="whitespace-nowrap font-mono">{shift.startTime}–{shift.endTime}{shift.endsNextDay ? ' +1' : ''}</span>
            <span className="text-xs">{calendar('open', { count })}</span></span></span>
      </button>)}</div>
      {!creating ? <button type="button" disabled={pending} onClick={() => setCreating(true)} className={styles.secondaryAction}>{t('newShift')}</button> :
        <form className={styles.assignmentForm} onSubmit={event => {
          event.preventDefault(); const fields = new FormData(event.currentTarget);
          void choose({ roleId: String(fields.get('roleId')), start: String(fields.get('start')), end: String(fields.get('end')) });
        }}>
          <h3>{calendar('createShift')}</h3>
          <label className="block text-sm">{t('role')}<select name="roleId" defaultValue={roleId} disabled={pending} className={selectClass} onChange={event => { setHours(roleShiftHours(windows, date, event.target.value, hours, hoursEdited.current)); }}>
            {roles.filter(r => selected?.roleIds.includes(r.id)).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label>
          <div className="flex gap-3"><label className="min-w-0 flex-1 text-sm">{calendar('start')}<TimeInput className={`${fieldClass} font-mono`} required name="start" value={hours.start} disabled={pending} onChange={event => { hoursEdited.current = true; setHours({ ...hours, start: event.target.value }); }} /></label>
            <label className="min-w-0 flex-1 text-sm">{calendar('end')}<TimeInput className={`${fieldClass} font-mono`} required name="end" value={hours.end} disabled={pending} onChange={event => { hoursEdited.current = true; setHours({ ...hours, end: event.target.value }); }} /></label></div>
          <button type="submit" disabled={pending} className={`${styles.primary} ${styles.assignSubmit}`}>{t(pendingFeedback ? 'saving' : 'createAssign')}</button>
          {choices.length > 0 && <button type="button" disabled={pending} className={styles.secondaryAction} onClick={() => setCreating(false)}>{t('backToOpenings')}</button>}
        </form>}
    </> : !error && <p role="status" className="py-2 text-sm">{checkingFeedback ? t('checking') : ''}</p>}
  </div>;
}
