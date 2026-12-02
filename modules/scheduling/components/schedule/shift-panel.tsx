'use client';

import { fadeExitShell } from './exit-shell';
import { useDelayedFeedback } from './use-delayed-feedback';
import { isClockTime, TimeInput } from '@/components/kit/time-input';

import {
  createContext, useContext, useEffect, useRef, useState, type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowsLeftRight, FloppyDisk, Plus, PushPin, Trash, UserCheck, UserMinus, WarningCircle, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './shift-panel.module.css';
import { dayFormat } from '@/lib/i18n/dates';
import { personStripe } from '@/lib/people/person-color';
import {
  buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit,
} from '@/components/kit/form-kit';
import type { DraftShift, DraftWarning } from '@/modules/scheduling/server/draft';
import type { GridShift } from '@/modules/scheduling/server/grid';
import type { ShiftPrecheck } from '@/modules/scheduling/server/precheck-read';
import { fromLocal, localParts } from '@/modules/scheduling/rules/zoned';
import { newShiftHours, roleShiftHours, type StaffingWindow } from '@/modules/scheduling/server/new-shift-hours';
import { AssignPicker, assignOptions, minutesOf, reasonOf } from './assign-picker';
import { secondClickGuard } from './calendar-pointer';
import { ShiftHistory } from './shift-history';
import { ShiftNote } from './shift-note';
import { AskToCover } from '../cover/ask-to-cover';

/**
 * The focused side panel behind every cell of the schedule grid (§4.4:
 * click-to-edit opens a panel, never a full-page navigation).
 *
 * One `<dialog>` for the whole grid rather than one per cell: a four-week
 * period carries hundreds of shifts, and the browser gives modal `<dialog>` the
 * focus trap, the Escape handler and the return of focus to the cell that
 * opened it — all of which a hand-rolled panel would have to reimplement and
 * get wrong.
 *
 * `'use client'` stops here. The grid, its weeks and its days stay server
 * components; only the cell button, the "+" and this panel need browser state.
 */

/** What the panel needs to edit a draft. Null while the period is not one. */
export type ShiftEditing = {
  periodId: string;
  /** A period covers one location, so every shift in it is at this one. */
  locationId: string;
  /** Everyone the caller may put on a shift; empty when the roster is unreadable. */
  employees: { id: string; name: string; locationIds: string[]; roleIds: string[]; leftAt?: number | null }[];
  /**
   * New-shift mode (D3): the roles a one-off shift can take and the tenant zone
   * (`ScheduleGridView.timeZone`) its wall-clock times are read in. Without
   * both, `AddShiftButton` renders nothing.
   */
  roles?: { id: string; name: string }[];
  timeZone?: string;
  /** `ScheduleGridView.minDailyRestHours`; without it a rest clash is named only after the write. */
  minDailyRestHours?: number;
  /** The location's staffing windows: a new shift without a prefill opens on its role's. */
  windows?: StaffingWindow[];
};

type Panel = {
  open: (shift: GridShift, employeeId?: string, view?: 'week' | 'month') => void;
  openNew: (date: string, prefill?: NewShiftPrefill) => void;
  /** The server's read of the open shift, arriving after an instant open. */
  refresh: (shift: GridShift) => void;
  canCreate: boolean;
};

/** A staffing-target window with no shift behind it yet: the new-shift form starts from it. */
export type NewShiftPrefill = { roleId: string; start: string; end: string };

const panel = createContext<Panel>({ open: () => {}, openNew: () => {}, refresh: () => {}, canCreate: false });

/** One surface's `secondClickGuard`, kept across renders. */
export function useSecondClickGuard() {
  const [guard] = useState(secondClickGuard);
  return guard;
}

/** One key–value row of the shift's facts: the term left, the value right, 44 px tall. */
function Row({ term, className = '', children }: { term: string; className?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 py-2">
      <dt className="shrink-0 text-zinc-600 dark:text-zinc-400">{term}</dt>
      <dd className={`flex items-center justify-end text-right ${className}`}>{children}</dd>
    </div>
  );
}

export function useShiftPanel() { return useContext(panel); }

type Outcome =
  | { action: 'assigned'; name: string; warnings: DraftWarning[] }
  | { action: 'retimed'; time: string; warnings: DraftWarning[] }
  | { action: 'created' }
  | { action: 'existing' };

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const nextDay = (date: string) =>
  new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
/**
 * Wall-clock times on a tenant-local day as instants in the tenant's zone —
 * never the browser's — with an end at or before the start running past midnight.
 * `exists` is false when a spring-forward skipped either wall time: `fromLocal`
 * would then resolve it to a different clock time, so the typed time must not
 * be sent (same round-trip check as `addCalendarPositions`, issue ).
 */
export const instantsOf = (date: string, start: string, end: string, timeZone: string) => {
  const endsNextDay = end <= start;
  const endDate = endsNextDay ? nextDay(date) : date;
  const startsAt = fromLocal(date, toMinutes(start), timeZone);
  const endsAt = fromLocal(endDate, toMinutes(end), timeZone);
  const roundTrips = (at: Date, onDate: string, time: string) => {
    const local = localParts(at, timeZone);
    return local.date === onDate && local.minutes === toMinutes(time);
  };
  return {
    endsNextDay,
    startsAt,
    endsAt,
    exists: roundTrips(startsAt, date, start) && roundTrips(endsAt, endDate, end),
  };
};

export function ShiftPanel({
  edit,
  status,
  shifts,
  children,
  onDismiss,
  beforeWrite,
  onHistory,
}: {
  edit?: ShiftEditing | null;
  /** The period's status, which the read-only pill names ("Published"). */
  status?: string;
  /** Complete authorized period, never just the visible week or mounted cards. */
  shifts: GridShift[];
  children: ReactNode;
  /** Embedded calendar owns selection; legacy period pages keep URL history. */
  onDismiss?: () => void;
  /** Calendar inspection defers draft creation until an explicit mutation. */
  beforeWrite?: (shift: GridShift) => Promise<{ periodId: string; shiftId: string }>;
  onHistory?: (result: unknown, name: string, time: string) => void;
}) {
  const t = useTranslations('ScheduleGrid');
  const tTime = useTranslations('ManualShiftTime');
  const locale = useLocale();
  const [shift, setShift] = useState<GridShift | null>(null);
  const [newDate, setNewDate] = useState<string | null>(null);
  // The person picker starts on this choice, afresh for every shift the panel opens.
  const [initialChoice, setInitialChoice] = useState('');
  const [opened, setOpened] = useState(0);
  // Which write a refusal answers: an assignment's rules go to the picker, a retime's to the times.
  const [lastWrite, setLastWrite] = useState<'assign' | 'retime' | null>(null);
  // The retime the manager confirmed, kept on screen while it saves.
  const [retimeConfirm, setRetimeConfirm] = useState<DraftWarning[] | null>(null);
  const [draft, setDraft] = useState({ roleId: '', start: '09:00', end: '17:00' });
  const draftHoursEdited = useRef(false);
  // The open shift's own times, edited in place (GCAL QA P1: one change for a
  // retime, not an unassign plus a new position plus an assignment).
  const [times, setTimes] = useState({ start: '', end: '' });
  // The planned unpaid break in minutes, as typed.
  const [pause, setPause] = useState('');
  const startField = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // The server's read showed the shift changed since the calendar loaded.
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  // A save that closes the panel says so here, outside the dialog: the grid
  // repaints silently and focus goes back to the cell.
  const [announcement, setAnnouncement] = useState('');
  // Deleting asks first, inside the panel, naming whoever the shift takes with it.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const leaveButton = useRef<HTMLButtonElement>(null);
  const { pending: sending, error, errorDetail, feedback, send, sendDelete, clear } = useFormSubmit();
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState(false);
  // A typed start or end that the clocks skip; cleared as soon as a time changes.
  const [gapError, setGapError] = useState(false);
  const writing = useRef(false);
  const writeTarget = useRef<{ periodId: string; shiftId: string; sourceId: string } | null>(null);
  const [resolvedTarget, setResolvedTarget] = useState<{ periodId: string; sourceId: string } | null>(null);
  const pending = sending || preparing;
  const pendingFeedback = useDelayedFeedback(pending);
  useEffect(() => { if (prepareError && !preparing) feedback.current?.focus(); }, [prepareError, preparing, feedback]);
  useEffect(() => { if (gapError) feedback.current?.focus(); }, [gapError, feedback]);
  const dialog = useRef<HTMLDialogElement>(null);
  const focusedAction = useRef(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const activeDialog = Boolean(shift || newDate);
  useEffect(() => {
    if (!activeDialog) return;
    const root = document.documentElement, previous = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = previous; };
  }, [activeDialog]);
  useEffect(() => {
    if (focusedAction.current || !dialog.current?.open) return;
    const action = dialog.current.querySelector<HTMLElement>('[data-primary-action]:not(:disabled)');
    if (action) { action.focus(); focusedAction.current = true; }
  });
  // The write's rule checks run read-only for everyone, keyed by the
  // shift and its holder so a stale answer never labels another state.
  const [precheck, setPrecheck] = useState<{ key: string; data: ShiftPrecheck } | null>(null);
  const effectivePeriodId = resolvedTarget?.periodId ?? edit?.periodId;
  // The times are in the key too: a retime moves what every candidate would clash with.
  const precheckKey = shift && edit ? `${effectivePeriodId}:${shift.id}:${shift.employeeId ?? ''}:${shift.startsAt}:${shift.endsAt}` : null;
  useEffect(() => {
    if (!precheckKey || !edit || !shift) return;
    let current = true;
    // A published day has no draft to precheck yet, and inspecting it must not
    // make one: the calendar's check reads the same rules for the same role,
    // day and hours without writing.
    const position = { venue: edit.locationId, date: shift.date, roleId: shift.roleId, start: shift.startTime, end: shift.endTime };
    fetch(status === 'published' && !resolvedTarget
      ? `/api/owner/calendar/assignment?${new URLSearchParams(position)}`
      : `/api/owner/periods/${encodeURIComponent(effectivePeriodId!)}/shifts/${encodeURIComponent(shift.id)}/precheck`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { precheck?: ShiftPrecheck } | null) => {
        if (current && body?.precheck) setPrecheck({ key: precheckKey, data: body.precheck });
      })
      // Advisory only: without it the options fall back to what the grid knows.
      .catch(() => {});
    return () => { current = false; };
  }, [precheckKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const checked = precheck && precheck.key === precheckKey ? precheck.data : null;

  const router = useRouter();
  const pathname = usePathname();
  useSearchParams(); // Subscribe to Back/Forward; read synchronous history below.
  const pushed = useRef(false);
  const closing = useRef<string | null>(null);
  const refreshAfterClose = useRef(false);
  useEffect(() => {
    // Forward may arrive before React renders the intervening Back URL.
    // A real history traversal ends the close guard even if that render is skipped.
    const onHistory = () => { closing.current = null; };
    window.addEventListener('popstate', onHistory);
    return () => window.removeEventListener('popstate', onHistory);
  }, []);
  // The rest of the period as it stood when the panel opened; the complete
  // authorized snapshot from the `shifts` prop, never just mounted cells.
  const peers = shifts.filter((peer) => peer.id !== shift?.id && peer.id !== resolvedTarget?.sourceId);

  // `showModal` is what makes the panel modal; rendering the element open
  // through the `open` attribute would not trap focus or close on Escape.
  // A pointer opening settles in; one from the keyboard appears at once.
  const secondClick = useSecondClickGuard();
  function closeDialog() {
    fadeExitShell(dialog.current);
    // Remove private shift details before the empty shell can paint.
    flushSync(() => { setShift(null); setNewDate(null); });
    dialog.current?.close();
  }
  function showDialog() {
    dialog.current?.toggleAttribute('data-instant', Boolean(document.activeElement?.matches(':focus-visible')));
    dialog.current?.showModal();
    secondClick.opened();
  }
  function show(next: GridShift, employeeId?: string) {
    focusedAction.current = false;
    writeTarget.current = null;
    setResolvedTarget(null);
    setPrepareError(false);
    clear();
    setOutcome(null);
    setAnnouncement('');
    setConfirmingDelete(false);
    setConfirmingLeave(false);
    setNewDate(null);
    setShift(next);
    setTimes({ start: next.startTime, end: next.endTime });
    setPause(String(next.breakMinutes ?? 0));
    setInitialChoice(employeeId ?? next.employeeId ?? '');
    setOpened((count) => count + 1);
    setLastWrite(null);
    setRetimeConfirm(null);
    setChangedElsewhere(false);
    showDialog();
  }

  // The panel opened from the calendar's own read; the server's answer follows.
  // A shift changed meanwhile shows its current facts. Times typed
  // or a person chosen are kept rather than overwritten, and the panel says so.
  function refresh(next: GridShift) {
    if (!shift || next.id !== shift.id || writing.current || pending) return;
    if (next.employeeId === shift.employeeId && next.startsAt === shift.startsAt && next.endsAt === shift.endsAt
      && next.isOpen === shift.isOpen && next.roleId === shift.roleId && (next.note ?? null) === (shift.note ?? null)) return;
    setShift(next);
    if (times.start === shift.startTime && times.end === shift.endTime) setTimes({ start: next.startTime, end: next.endTime });
    if (initialChoice === (shift.employeeId ?? '')) setInitialChoice(next.employeeId ?? '');
    setChangedElsewhere(true);
  }

  function open(next: GridShift, employeeId?: string, view?: 'week' | 'month') {
    if (onDismiss) { show(next, employeeId); return; }
    closing.current = null;
    const params = new URLSearchParams(window.location.search);
    params.set('shift', next.id);
    params.set('date', next.date);
    if (view || !params.has('view')) params.set('view', view ?? 'week');
    pushed.current = true;
    // Native history keeps opening immediate; Back/Forward still update the
    // router's search params, as in the shared kit panel's URL contract.
    window.history.pushState(null, '', `${pathname}?${params}`);
    show(next, employeeId);
  }

  // Deep links select their date on the server, including off-screen weeks.
  // The complete snapshot also makes Forward work without mounted-card state.
  useEffect(() => {
    if (onDismiss) return;
    // Next updates searchParams in a transition; history itself is synchronous.
    // Read it directly so an urgent create/open render cannot close the panel
    // before that transition or the refreshed snapshot catches up.
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get('shift');
    if (!wanted) {
      closing.current = null;
      // Back can restore the pre-edit RSC snapshot after the save's refresh.
      // Refresh the destination only once history has actually closed the panel.
      if (refreshAfterClose.current) {
        refreshAfterClose.current = false;
        router.refresh();
      }
      if (shift) queueMicrotask(() => {
        if (dialog.current?.open && !new URLSearchParams(window.location.search).has('shift')) closeDialog();
      });
      return;
    }
    if (closing.current === wanted) return;
    const target = shifts.find((item) => item.id === wanted);
    if (!target || shift?.id === target.id) return;
    if (params.get('date') !== target.date) {
      params.set('date', target.date);
      window.history.replaceState(null, '', `${pathname}?${params}`);
    }
    const buttons = document.querySelectorAll<HTMLElement>(`[data-shift-id="${CSS.escape(wanted)}"]`);
    for (const button of buttons) {
      const disclosure = button.closest('details');
      if (disclosure) disclosure.open = true;
    }
    [...buttons].find((button) => button.getClientRects().length > 0)?.focus();
    show(target);
  });

  function onClose() {
    if (onDismiss) { router.refresh(); onDismiss(); return; }
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get('shift');
    closing.current = wanted;
    setShift(null); setNewDate(null); setOutcome(null); setConfirmingDelete(false); setConfirmingLeave(false); setGapError(false); clear();
    if (!wanted) { pushed.current = false; return; }
    if (pushed.current) { pushed.current = false; router.back(); return; }
    params.delete('shift');
    window.history.replaceState(null, '', `${pathname}?${params}`);
  }

  const roles = edit?.roles ?? [];
  const canCreate = Boolean(edit && edit.timeZone && roles.length > 0);
  function openNew(date: string, prefill?: NewShiftPrefill) {
    focusedAction.current = false;
    writeTarget.current = null;
    setResolvedTarget(null);
    setPrepareError(false);
    setGapError(false);
    clear();
    setOutcome(null);
    setAnnouncement('');
    setShift(null);
    setNewDate(date);
    draftHoursEdited.current = Boolean(prefill);
    setDraft((prev) => {
      if (prefill && roles.some((r) => r.id === prefill.roleId)) return prefill;
      const roleId = roles.some((r) => r.id === prev.roleId) ? prev.roleId : roles[0]?.id ?? '';
      return { roleId, ...newShiftHours(edit?.windows ?? [], date, roleId) };
    });
    showDialog();
  }

  async function writeShift(write: (url: string) => Promise<void>) {
    if (!shift || !edit || writing.current) return;
    writing.current = true;
    setPreparing(true);
    setPrepareError(false);
    try {
      const target = writeTarget.current ?? (beforeWrite ? await beforeWrite(shift) : { periodId: edit.periodId, shiftId: shift.id });
      writeTarget.current = { ...target, sourceId: writeTarget.current?.sourceId ?? shift.id };
      setResolvedTarget(writeTarget.current);
      // A warning keeps the editor open; subsequent writes must use its draft id.
      setShift(previous => previous ? { ...previous, id: target.shiftId } : previous);
      await write(`/api/owner/periods/${encodeURIComponent(target.periodId)}/shifts/${encodeURIComponent(target.shiftId)}`);
    } catch {
      setPrepareError(true);
    } finally {
      writing.current = false;
      setPreparing(false);
    }
  }

  // The write is answered with every rule it breaks, so the panel can name them
  // (§3.1 step 3); it saves a rule break only with `acknowledge` naming each one.
  // A clean assignment closes the panel, as a delete does, so the
  // grid shows it at once. One that breaks a rule stays open to list them, and
  // the shift is patched from that answer rather than re-read: `router.refresh`
  // repaints the grid underneath, but this dialog holds its own copy of the cell
  // that opened it.
  async function assign(personId: string, acknowledge: DraftWarning[]) {
    const person = edit?.employees.find((e) => e.id === personId);
    if (!shift || !edit || !person || person.id === shift.employeeId) return;
    setOutcome(null);
    setLastWrite('assign');
    const saved = (body: unknown) => {
      onHistory?.(body, person.name, `${shift.startTime}–${shift.endTime}`);
      refreshAfterClose.current = true;
      const warnings = (body as { warnings?: unknown } | null)?.warnings;
      if (!Array.isArray(warnings) || warnings.length === 0) {
        setAnnouncement(t('editAssigned', { name: person.name }));
        closeDialog();
        return;
      }
      setOutcome({ action: 'assigned', name: person.name, warnings: warnings as DraftWarning[] });
      setShift((prev) => (prev
        ? { ...prev, isOpen: false, employeeId: person.id, employeeName: person.name, isManualOverride: true, reasons: null, swap: undefined }
        : prev));
    };
    // A published day has no draft yet: its next version and this assignment
    // are one write, so a refusal leaves no draft behind. The
    // panel's other edits still prepare the draft first (`beforeWrite`).
    if (beforeWrite && !writeTarget.current) {
      const source = shift.id;
      await send('/api/owner/calendar/assignment', {
        venue: edit.locationId, date: shift.date, shiftId: source, roleId: shift.roleId,
        start: shift.startTime, end: shift.endTime, employeeId: person.id, replace: true, acknowledge,
      }, null, (body) => {
        const draft = (body as { shift?: DraftShift } | null)?.shift;
        if (draft) {
          writeTarget.current = { periodId: draft.periodId, shiftId: draft.id, sourceId: source };
          setResolvedTarget(writeTarget.current);
          setShift((prev) => (prev ? { ...prev, id: draft.id } : prev));
        }
        saved(body);
      });
      return;
    }
    await writeShift(url => send(`${url}/assignment`, { employeeId: person.id, acknowledge }, null, saved));
  }

  async function leaveOpen() {
    if (!shift?.employeeId) return;
    // Captured before the write clears it: a misclick should not also erase the
    // only record of who this shift was taken from (P1).
    const removedName = shift?.employeeName ?? '';
    setOutcome(null);
    await writeShift(url => sendDelete(`${url}/assignment`, (body) => {
      onHistory?.(body, removedName, `${shift.startTime}–${shift.endTime}`);
      refreshAfterClose.current = true;
      setAnnouncement(t('editLeftOpen', { name: removedName }));
      closeDialog();
    }));
  }

  // A move that breaks a rule for the holder is refused, naming the rules,
  // until the manager retimes anyway with exactly those; once
  // saved, the rules it breaks are shown exactly as an assignment's are.
  async function retime(acknowledge: DraftWarning[] = []) {
    if (!shift || !edit?.timeZone || !isClockTime(times.start) || !isClockTime(times.end)) return;
    const { startsAt, endsAt, endsNextDay } = instantsOf(shift.date, times.start, times.end, edit.timeZone);
    const label = `${times.start}–${times.end}`;
    setOutcome(null);
    setLastWrite('retime');
    await writeShift(url => send(
      url,
      { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), acknowledge },
      null,
      (body) => {
        onHistory?.(body, shift.employeeName ?? '', label);
        refreshAfterClose.current = true;
        const { shift: moved, warnings = [] } = body as { shift: DraftShift; warnings?: DraftWarning[] };
        // The break as saved, which a retime drops when it no longer fits (ADR 0059).
        setShift((prev) => (prev
          ? {
            ...prev, startTime: times.start, endTime: times.end, endsNextDay,
            startsAt: Date.parse(moved.startsAt), endsAt: Date.parse(moved.endsAt), breakMinutes: moved.breakMinutes, isManualOverride: true, swap: undefined,
          }
          : prev));
        setPause(String(moved.breakMinutes));
        if (warnings.length === 0) {
          setAnnouncement(t('editRetimed', { time: label }));
          closeDialog();
          return;
        }
        setOutcome({ action: 'retimed', time: label, warnings });
      },
      'PATCH',
    ));
  }

  // The planned unpaid break (ADR 0059): one write of its own, a manual edit
  // like a retime, and the panel closes on success as a clean retime does.
  async function saveBreak() {
    const minutes = Number(pause);
    if (!shift || !Number.isInteger(minutes) || minutes < 0 || minutes > breakMax) return;
    setOutcome(null);
    setLastWrite(null);
    await writeShift(url => send(`${url}/break`, { breakMinutes: minutes }, null, (body) => {
      onHistory?.(body, shift.employeeName ?? '', `${shift.startTime}–${shift.endTime}`);
      refreshAfterClose.current = true;
      setShift((prev) => (prev ? { ...prev, breakMinutes: minutes, isManualOverride: true } : prev));
      setAnnouncement(t('breakSaved', { minutes }));
      closeDialog();
    }, 'PUT'));
  }

  // The note for whoever works the shift, written like every edit
  // here; the panel stays open and the note block confirms it.
  async function saveNote(note: string) {
    let saved = false;
    setOutcome(null);
    await writeShift(url => send(`${url}/note`, { note }, null, (body) => {
      saved = true;
      onHistory?.(body, shift?.employeeName ?? '', shift ? `${shift.startTime}–${shift.endTime}` : '');
      refreshAfterClose.current = true;
      const next = (body as { note?: string | null } | null)?.note ?? null;
      setShift((prev) => (prev ? { ...prev, note: next } : prev));
    }, 'PUT'));
    return saved;
  }

  // Removes the shift, and its assignment with it, from the draft. The panel
  // closes on success, which cleans up `?shift=` as a close does and refreshes
  // the grid once history has settled; a refusal (the period was published in
  // another tab: `period_not_draft`) stays in the panel as a message.
  async function removeShift() {
    if (!shift || !edit) return;
    setOutcome(null);
    await writeShift(url => sendDelete(
      url,
      (body) => {
        onHistory?.(body, shift.employeeName ?? '', `${shift.startTime}–${shift.endTime}`);
        refreshAfterClose.current = true;
        closeDialog();
      },
    ));
    setConfirmingDelete(false);
  }

  // D3: a one-off shift on the day the "+" sat under.
  async function create() {
    const role = roles.find((r) => r.id === draft.roleId);
    if (!edit?.timeZone || !newDate || !role || !isClockTime(draft.start) || !isClockTime(draft.end)) return;
    const date = newDate;
    const { startsAt, endsAt, endsNextDay, exists } = instantsOf(date, draft.start, draft.end, edit.timeZone);
    setOutcome(null);
    if (!exists) { setGapError(true); return; }
    // Hours that match an opening already on that day fill it rather than add a
    // second position beside it and leave it open (owner report).
    const opening = shifts.find((s) => s.isOpen && !s.staffingDemand && s.date === date && s.roleId === role.id
      && s.startsAt === startsAt.getTime() && s.endsAt === endsAt.getTime());
    if (opening) {
      open(opening);
      setOutcome({ action: 'existing' });
      return;
    }
    await send(
      `/api/owner/periods/${encodeURIComponent(edit.periodId)}/shifts`,
      { roleId: role.id, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
      null,
      (record) => {
        onHistory?.(record, '', `${draft.start}–${draft.end}`);
        refreshAfterClose.current = true;
        const created = (record as { shift: DraftShift }).shift;
        // The panel turns into the new shift, so assigning it is the next step
        // rather than another click on the grid.
        focusedAction.current = false;
        setNewDate(null);
        setInitialChoice('');
        setOpened((count) => count + 1);
        setShift({
          id: created.id, date, startTime: draft.start, endTime: draft.end, endsNextDay,
          startsAt: Date.parse(created.startsAt), endsAt: Date.parse(created.endsAt),
          roleId: role.id, roleName: role.name, employeeId: null, employeeName: null,
          isOpen: true, isManualOverride: true, reasons: null,
        });
        setOutcome({ action: 'created' });
        if (onDismiss) return;
        const params = new URLSearchParams(window.location.search);
        params.set('shift', created.id);
        params.set('date', date);
        pushed.current = true;
        window.history.pushState(null, '', `${pathname}?${params}`);
      },
    );
  }

  // `date` is already the tenant's local calendar day (`grid.ts` placed it
  // there), so it is formatted as a plain date anchored at UTC — a second zone
  // applied here would move it off the day it was rostered on.
  const dateLabel = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const formatDate = (date: string) => dateLabel.format(new Date(`${date}T00:00:00Z`));
  const hoursLabel = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });

  const eligibleCount = shift && edit
    ? assignOptions({
      employees: edit.employees, locationId: edit.locationId, shift, peers,
      check: checked, minDailyRestHours: edit.minDailyRestHours, locale,
    }).options.filter((option) => option.rank === 0 && !option.disabled).length
    : 0;
  // A refused write names the rules it breaks: the picker (an assignment) or
  // the times (a retime) ask to go ahead anyway instead of the panel showing an error.
  const refusedRules = errorDetail?.error === 'candidate_unavailable' && Array.isArray(errorDetail.warnings)
    ? errorDetail.warnings as DraftWarning[]
    : null;
  const breaks = lastWrite === 'assign' ? refusedRules : null;
  const timeEdited = Boolean(shift && (times.start !== shift.startTime || times.end !== shift.endTime));
  const timeInvalid = timeEdited && (!isClockTime(times.start) || !isClockTime(times.end));
  const timesChanged = timeEdited && !timeInvalid;
  // Once the shift has the typed times, the question has been answered; a
  // confirmed list stays only while it saves, so another error stands alone.
  const retimeBreaks = timesChanged ? (lastWrite === 'retime' && refusedRules) || (pending && retimeConfirm) || null : null;
  const retimeRules = retimeBreaks?.map((rule) => t(`reason_${reasonOf[rule]}`)).join(', ') ?? '';
  // Shorter than the shift and no longer than the column allows (`shift_break_minutes_ck`).
  const breakMax = shift ? Math.min(240, Math.max(0, Math.round((shift.endsAt - shift.startsAt) / 60_000) - 1)) : 0;
  const breakEdited = Boolean(shift) && pause !== String(shift?.breakMinutes ?? 0);
  const breakInvalid = breakEdited && (!/^\d+$/.test(pause) || Number(pause) > breakMax);
  const breakChanged = breakEdited && !breakInvalid && Number(pause) !== (shift?.breakMinutes ?? 0);
  const changeTimes = (next: typeof times) => {
    setTimes(next);
    setRetimeConfirm(null);
    if (lastWrite === 'retime') clear();
  };

  const closeButton = (
    <button
      type="button"
      disabled={pending}
      onClick={closeDialog}
      title={t('close')}
      className="-m-2 inline-flex min-h-11 min-w-11 shrink-0 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <X size={20} {...icon} />
      <span className="sr-only">{t('close')}</span>
    </button>
  );

  const errorLine = ((error && !refusedRules) || prepareError || gapError) && (
    <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
      {prepareError ? t('unavailable') : error ? t(error) : gapError ? tTime('nonexistent', { timeZone: edit?.timeZone ?? '' }) : null}
    </p>
  );

  return (
    <panel.Provider value={{ open, openNew, refresh, canCreate }}>
      {children}
      <dialog
        ref={dialog}
        aria-labelledby="shift-panel-title"
        onClose={onClose}
        onCancel={event => { event.preventDefault(); if (!writing.current && !pending) closeDialog(); }}
        onMouseDownCapture={secondClick.swallow}
        onClickCapture={secondClick.swallow}
        // A click on the backdrop targets the dialog itself; one on the panel
        // targets its content, so this dismisses without swallowing the panel.
        onClick={(event) => { if (event.target === dialog.current && !writing.current && !pending) closeDialog(); }}
        className={styles.dialog}
      >
        {newDate && edit && (
          <div className="flex flex-col gap-5 p-5">
            <div className="flex items-start justify-between gap-4">
              <h2 id="shift-panel-title" className="text-xl font-medium text-balance">
                {t('newTitle', { date: formatDate(newDate) })}
              </h2>
              {closeButton}
            </div>
            <div className="space-y-4">
              {/* One role is no choice (P6); it is used without asking. */}
              {roles.length > 1 && (
                <div>
                  <label htmlFor="shift-panel-role" className={labelClass}>{t('newRole')}</label>
                  <select
                    id="shift-panel-role"
                    className={`${selectClass} mt-2`}
                    value={draft.roleId}
                    disabled={pending}
                    onChange={(event) => {
                      const roleId = event.target.value;
                      setDraft({ ...draft, roleId, ...roleShiftHours(edit?.windows ?? [], newDate, roleId, { start: draft.start, end: draft.end }, draftHoursEdited.current) });
                    }}
                  >
                    {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                  </select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="shift-panel-start" className={labelClass}>{t('newStart')}</label>
                  <TimeInput
                    id="shift-panel-start" required className={`${fieldClass} mt-2 font-mono tabular-nums`}
                    value={draft.start} disabled={pending}
                    onChange={(event) => { setGapError(false); draftHoursEdited.current = true; setDraft({ ...draft, start: event.target.value }); }}
                  />
                </div>
                <div>
                  <label htmlFor="shift-panel-end" className={labelClass}>{t('newEnd')}</label>
                  <TimeInput
                    id="shift-panel-end" required className={`${fieldClass} mt-2 font-mono tabular-nums`}
                    value={draft.end} disabled={pending}
                    onChange={(event) => { setGapError(false); draftHoursEdited.current = true; setDraft({ ...draft, end: event.target.value }); }}
                  />
                </div>
              </div>
              {draft.start && draft.end && draft.end <= draft.start && <p className={helpClass}>{t('endsNextDay')}</p>}
              <button
                type="button"
                disabled={pending || !draft.roleId || !isClockTime(draft.start) || !isClockTime(draft.end)}
                data-primary-action data-assignment-action
                onClick={create}
                aria-busy={pending}
                className={buttonClass}
              >
                {t(pendingFeedback ? 'editSaving' : 'newCreate')}
              </button>
              {errorLine}
            </div>
          </div>
        )}

        {shift && (
          <div className="flex flex-col gap-5 p-5">
            <div>
              <div className="flex items-start justify-between gap-4">
                <h2 id="shift-panel-title" className="text-xl font-medium text-balance">{shift.roleName}</h2>
                {closeButton}
              </div>
              {/* The same fact in the same slot on every shift (§4.3 density):
                  a manager scanning ten of them reads the rows, not prose. */}
              <dl className="mt-4 text-sm">
                <Row term={t('rowPerson')} className="gap-1.5 font-medium [overflow-wrap:anywhere]">
                  {shift.isOpen
                    ? <span className="text-amber-900 dark:text-amber-200">{t('unassignedPerson')}</span>
                    : <><UserCheck size={16} {...icon} className="shrink-0" />{shift.employeeName}</>}
                </Row>
                <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 py-2 text-xs">
                  <dt className="sr-only">{t('rowStatus')}</dt>
                  <dd className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium">{status === 'draft' || resolvedTarget ? t('draftPill') : t('readOnlyPill', { status: status ?? '' })}</span>
                  {shift.isOpen && (
                    <span className="flex items-center gap-1 font-medium text-amber-900 dark:text-amber-200">
                      <WarningCircle size={14} {...icon} className="shrink-0" />
                      {t(shift.needsReassigning ? 'needsReassigning' : 'open')}
                    </span>
                  )}
                  {shift.isManualOverride && (
                    <span className="flex items-center gap-1 text-indigo-900 dark:text-indigo-200">
                      <PushPin size={14} {...icon} className="shrink-0" />
                      {t('override')}
                    </span>
                  )}
                  {shift.swap && (
                    <span className="flex items-center gap-1">
                      <ArrowsLeftRight size={14} {...icon} className="shrink-0" />
                      {t(shift.swap === 'offered' ? 'swapOffered' : 'swapPending')}
                    </span>
                  )}
                  </dd>
                  <dt className="sr-only">{t('rowDate')}</dt>
                  <dd className="font-medium">{formatDate(shift.date)}</dd>
                  <dt className="sr-only">{t('rowTime')}</dt>
                  <dd className="flex items-center gap-2">
                  <span className="font-mono font-medium whitespace-nowrap tabular-nums">
                    {shift.startTime}–{shift.endTime}
                    {shift.endsNextDay && <span aria-hidden className="ml-1 font-sans">{t('nextDayMark')}</span>}
                  </span>
                  {shift.endsNextDay && <span className="sr-only">{t('endsNextDay')}</span>}
                  <span className="rounded-full bg-zinc-200 px-2 py-1 text-xs font-medium tabular-nums dark:bg-zinc-800">
                    {shift.breakMinutes
                      ? t('rowLengthBreak', { hours: hoursLabel.format(minutesOf(shift) / 60), minutes: shift.breakMinutes })
                      : t('rowLength', { hours: hoursLabel.format(minutesOf(shift) / 60) })}
                  </span>
                  </dd>
                </div>
              </dl>
            </div>

            {changedElsewhere && <p role="status" className="text-sm leading-6 text-amber-900 dark:text-amber-200">{t('editChangedElsewhere')}</p>}

            {shift.isOpen && (
                <section aria-labelledby="shift-panel-open" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-amber-600 bg-amber-100/70 px-3 py-2 text-sm leading-6 dark:border-amber-500 dark:bg-amber-950/40">
                  <h3 id="shift-panel-open" className="font-medium text-amber-900 dark:text-amber-100">{t('open')}</h3>
                  {edit && <p className="text-amber-900 dark:text-amber-100">{t('eligiblePeople', { count: eligibleCount })}</p>}
                </section>
            )}
            {/* Ask to cover (ADR 0068) for a real opening (the read refuses a started one):
                the read names the published shift behind a draft copy, and a
                shift the draft added, or a never-published draft, has none. */}
            {edit && shift.isOpen && !shift.staffingDemand && !shift.noPublishedSource && (
              <AskToCover key={`${effectivePeriodId}:${shift.id}`} periodId={effectivePeriodId!} shiftId={shift.id} />
            )}

            {!edit
              ? <p className={helpClass}>{t('editReadOnly')}</p>
              : edit.employees.length === 0
                ? <p className={helpClass}>{t('editNoRoster')}</p>
                : (
                  // A filled shift leads with handing it to someone else (owner
                  // feedback 2026-10-11): focus lands on the person, not on removal.
                  <div role={shift.isOpen ? undefined : 'group'} aria-labelledby={shift.isOpen ? undefined : 'shift-panel-reassign'}>
                    <noscript><p className="mb-2 text-sm leading-6">{t('editJavascriptRequired')}</p></noscript>
                    {!shift.isOpen && <h3 id="shift-panel-reassign" className="mb-3 text-base font-medium">{t('reassignTitle')}</h3>}
                    <AssignPicker
                      key={opened}
                      id="shift-panel-employee"
                      employees={edit.employees}
                      locationId={edit.locationId}
                      shift={shift}
                      peers={peers}
                      check={checked}
                      minDailyRestHours={edit.minDailyRestHours}
                      initial={initialChoice}
                      pending={pending}
                      refused={breaks}
                      onAssign={assign}
                      onCancel={clear}
                    />
                  </div>
                )}

            {/* The shift's own times, in the same fields the new-shift form uses.
                A published shift is copied into a draft on save, like every other
                write here (`beforeWrite`), never changed in place. */}
            {edit?.timeZone && (
              <div role="group" aria-label={t('timesTitle')} className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="shift-panel-edit-start" className={labelClass}>{t('newStart')}</label>
                    <TimeInput
                      ref={startField}
                      id="shift-panel-edit-start" required aria-invalid={timeInvalid && !isClockTime(times.start) || undefined} aria-describedby={timeInvalid ? 'shift-panel-time-error' : undefined} className={`${fieldClass} mt-2 font-mono tabular-nums`}
                      value={times.start} disabled={pending}
                      onChange={(event) => changeTimes({ ...times, start: event.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="shift-panel-edit-end" className={labelClass}>{t('newEnd')}</label>
                    <TimeInput
                      id="shift-panel-edit-end" required aria-invalid={timeInvalid && !isClockTime(times.end) || undefined} aria-describedby={timeInvalid ? 'shift-panel-time-error' : undefined} className={`${fieldClass} mt-2 font-mono tabular-nums`}
                      value={times.end} disabled={pending}
                      onChange={(event) => changeTimes({ ...times, end: event.target.value })}
                    />
                  </div>
                </div>
                {timeInvalid && <p id="shift-panel-time-error" role="status" className="mt-2 text-sm text-red-700 dark:text-red-300">{t('timeInvalid')}</p>}
                {times.start && times.end && times.end <= times.start && <p className={`${helpClass} mt-2`}>{t('endsNextDay')}</p>}
                {retimeBreaks?.length ? (
                  <div role="group" aria-labelledby="shift-panel-retime-breaks" className="mt-3">
                    <p id="shift-panel-retime-breaks" className="text-sm leading-6">
                      {t('retimeBreaks', { time: `${times.start}–${times.end}`, count: retimeBreaks.length, name: shift.employeeName ?? '' })}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-3">
                      <button
                        type="button"
                        autoFocus
                        disabled={pending}
                        onClick={() => { setRetimeConfirm(retimeBreaks); void retime(retimeBreaks); }}
                        aria-busy={pending}
                        className={buttonClass}
                      >
                        {t(pendingFeedback ? 'editSaving' : 'retimeAnyway', { rules: retimeRules })}
                      </button>
                      <button type="button" disabled={pending} onClick={() => { setRetimeConfirm(null); clear(); startField.current?.focus(); }} className={secondaryButtonClass}>
                        {t('retimeCancel')}
                      </button>
                    </div>
                  </div>
                ) : timesChanged ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => retime()}
                    aria-busy={pending}
                    className={`${buttonClass} mt-3 inline-flex items-center justify-center gap-2`}
                  >
                    <FloppyDisk size={18} {...icon} />{t(pendingFeedback ? 'editSaving' : 'timesSave')}
                  </button>
                ) : null}
              </div>
            )}

            {/* The planned unpaid break, saved on its own like the times.
                Shown once the shift's break is known: a shift just created here
                has the business's rule and shows it when reopened. */}
            {edit?.timeZone && shift.breakMinutes !== undefined && (
              <div className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
                <label htmlFor="shift-panel-break" className={labelClass}>{t('breakLabel')}</label>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <div className="w-28">
                    <input
                      id="shift-panel-break" type="number" inputMode="numeric" min={0} max={breakMax} step={5}
                      aria-invalid={breakInvalid || undefined}
                      aria-describedby={breakInvalid ? 'shift-panel-break-error' : undefined}
                      className={`${fieldClass} font-mono tabular-nums`}
                      value={pause} disabled={pending}
                      onChange={(event) => setPause(event.target.value)}
                    />
                  </div>
                  {breakChanged && <button
                    type="button"
                    disabled={pending}
                    onClick={saveBreak}
                    aria-busy={pending}
                    className={`${buttonClass} inline-flex items-center justify-center gap-2`}
                  >
                    <FloppyDisk size={18} {...icon} />{t(pendingFeedback ? 'editSaving' : 'breakSave')}
                  </button>}
                </div>
                {breakInvalid && <p id="shift-panel-break-error" role="status" className="mt-2 text-sm text-red-700 dark:text-red-300">{t('breakInvalid', { max: breakMax })}</p>}
              </div>
            )}

            <ShiftNote key={opened} note={shift.note ?? null} pending={pending} onSave={edit ? saveNote : undefined} />

            {errorLine}
            {outcome && !error && !pending && (
              <div ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 focus:outline-none">
                <p>
                  {outcome.action === 'assigned'
                    ? t('editAssignedBroke', { name: outcome.name, count: outcome.warnings.length })
                    : outcome.action === 'retimed'
                      ? t('editRetimedBroke', { time: outcome.time, count: outcome.warnings.length })
                      : t(outcome.action === 'existing' ? 'newExisting' : 'newCreated')}
                </p>
                {'warnings' in outcome && (
                  <ul className="mt-2 space-y-2">
                    {outcome.warnings.map((warning) => (
                      <li key={warning}>
                        <span className="font-medium">{t(`reason_${reasonOf[warning]}`)}</span>
                        <span className="text-zinc-700 dark:text-zinc-300"> — {t(`fix_${reasonOf[warning]}`)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {/* Who changed it, across versions; a staffing gap is no shift yet. */}
            {!shift.staffingDemand && <ShiftHistory key={shift.id} shiftId={shift.id} />}
            {/* Draft only: `edit` is null for any other status (§3.1). */}
            {edit && (
              <div className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
                {confirmingDelete
                  ? (
                    <div role="group" aria-labelledby="shift-panel-delete-question" className="space-y-3">
                      <p id="shift-panel-delete-question" className="text-sm leading-6 font-medium">
                        {shift.employeeName ? t('deleteQuestionAssigned', { name: shift.employeeName }) : t('deleteQuestion')}
                      </p>
                      <div className="flex flex-wrap gap-3">
                        <button type="button" disabled={pending} onClick={removeShift} className={`${secondaryButtonClass} inline-flex items-center gap-2 text-red-700 dark:text-red-300`}>
                          <Trash size={18} {...icon} />{t(pendingFeedback ? 'editSaving' : 'deleteConfirm')}
                        </button>
                        <button type="button" autoFocus disabled={pending} onClick={() => { flushSync(() => setConfirmingDelete(false)); deleteButton.current?.focus(); }} className={`${secondaryButtonClass} inline-flex items-center gap-2`}>
                          <X size={18} {...icon} />{t('deleteCancel')}
                        </button>
                      </div>
                    </div>
                  )
                  : (
                    <button ref={deleteButton} type="button" disabled={pending} onClick={() => { clear(); setConfirmingDelete(true); }} className={`${secondaryButtonClass} inline-flex items-center gap-2 text-red-700 dark:text-red-300`}>
                      <Trash size={18} {...icon} />{t('deleteShift')}
                    </button>
                  )}
              </div>
            )}

            {edit && !shift.isOpen && (
              <div className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
                {confirmingLeave ? (
                  <div role="group" aria-labelledby="shift-panel-leave-question" className="space-y-3" onKeyDown={(event) => {
                    if (event.key !== 'Escape' || pending) return;
                    event.preventDefault(); event.stopPropagation();
                    flushSync(() => setConfirmingLeave(false)); leaveButton.current?.focus();
                  }}>
                    <p id="shift-panel-leave-question" className="text-sm font-medium">{t('leaveOpenQuestion')}</p>
                    <div className="flex flex-wrap gap-3">
                      <button type="button" disabled={pending} onClick={leaveOpen} aria-busy={pending} className={`${secondaryButtonClass} inline-flex items-center gap-2 text-red-700 dark:text-red-300`}>
                        <UserMinus size={18} {...icon} />{t(pendingFeedback ? 'editSaving' : 'editLeaveOpen')}
                      </button>
                      <button type="button" autoFocus disabled={pending} onClick={() => { flushSync(() => setConfirmingLeave(false)); leaveButton.current?.focus(); }} className={`${secondaryButtonClass} inline-flex items-center gap-2`}><X size={18} {...icon} />{t('deleteCancel')}</button>
                    </div>
                  </div>
                ) : (
                  <button ref={leaveButton} type="button" disabled={pending} onClick={() => { clear(); setConfirmingLeave(true); }} className={`${secondaryButtonClass} inline-flex items-center gap-2 text-red-700 dark:text-red-300`}>
                    <UserMinus size={18} {...icon} />{t('editLeaveOpen')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </dialog>
      <p role="status" className="sr-only">{announcement}</p>
    </panel.Provider>
  );
}

/**
 * The "+" in a draft's day heading (D3). Renders nothing unless the panel can
 * create a shift, so a published period or a roster without roles shows no
 * dead control (P4).
 */
export function AddShiftButton({ date }: { date: string }) {
  const t = useTranslations('ScheduleGrid');
  const locale = useLocale();
  const { openNew, canCreate } = useContext(panel);
  if (!canCreate) return null;
  const day = dayFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));

  return (
    <button
      type="button"
      onClick={() => openNew(date)}
      className="-m-2 inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <Plus size={16} {...icon} />
      <span className="sr-only">{t('newOpen', { date: day })}</span>
    </button>
  );
}

/** "Add shift" for one staffing-target gap: the new-shift form opens on its role and hours. */
export function PlanShiftButton({ date, prefill, label, name }: { date: string; prefill: NewShiftPrefill; label: string; name: string }) {
  const { openNew, canCreate } = useContext(panel);
  if (!canCreate) return null;
  return (
    <button
      type="button"
      onClick={() => openNew(date, prefill)}
      // Names the window, so each gap's button (and the form's own "Add shift") is told apart.
      aria-label={name}
      className="inline-flex min-h-11 touch-manipulation items-center gap-1 rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <Plus size={14} {...icon} className="shrink-0" />
      {label}
    </button>
  );
}

/** One grid cell. Opens the panel above; carries no state of its own. */
export function ShiftCard({ shift, compact = false }: { shift: GridShift; compact?: boolean }) {
  const t = useTranslations('ScheduleGrid');
  const { open } = useContext(panel);

  return (
    <button
      type="button"
      data-shift-id={shift.id}
      onClick={() => open(shift)}
      style={personStripe(shift.employeeColor)}
      className={[
        'flex min-h-11 w-full touch-manipulation flex-col gap-1 rounded-md border p-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        shift.isOpen
          ? 'border-amber-600 bg-amber-100/70 dark:border-amber-500 dark:bg-amber-950/40'
          : 'border-zinc-300 bg-zinc-100/60 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900/60 dark:hover:border-zinc-500',
      ].join(' ')}
    >
      <span className="font-mono text-xs whitespace-nowrap tabular-nums">
        {shift.startTime}–{shift.endTime}
        {shift.endsNextDay && (
          <span aria-hidden className="ml-1 font-sans text-zinc-700 dark:text-zinc-300">{t('nextDayMark')}</span>
        )}
      </span>
      {shift.endsNextDay && <span className="sr-only">{t('endsNextDay')}</span>}
      <span className="text-sm leading-5 font-medium [overflow-wrap:anywhere]">{shift.roleName}</span>
      <span
        className={`${compact && !shift.isOpen ? 'sr-only' : 'flex items-center gap-1 text-sm leading-5 [overflow-wrap:anywhere]'} ${
          shift.isOpen ? 'font-medium text-amber-900 dark:text-amber-200' : 'text-zinc-800 dark:text-zinc-200'
        }`}
      >
        {shift.isOpen
          ? <><WarningCircle size={14} {...icon} className="shrink-0" />{t(shift.needsReassigning ? 'needsReassigning' : 'open')}</>
          : <><UserCheck size={14} {...icon} className="shrink-0" />{shift.employeeName}</>}
      </span>
      {shift.isManualOverride && (
        <span className="flex items-center gap-1 text-xs text-indigo-900 dark:text-indigo-200">
          <PushPin size={14} {...icon} className="shrink-0" />
          {t('override')}
        </span>
      )}
      {shift.swap && (
        <span className="flex items-center gap-1 text-xs">
          <ArrowsLeftRight size={14} {...icon} className="shrink-0" />
          {t(shift.swap === 'offered' ? 'swapOffered' : 'swapPending')}
        </span>
      )}
    </button>
  );
}
