'use client';

import { motionMilliseconds } from './motion-duration';

import { TimeInput } from '@/components/kit/time-input';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
} from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowCounterClockwise,
  DotsThree,
  FileX,
  MagicWand,
  HandPalm,
  PaperPlaneTilt,
  Trash,
  ArrowsLeftRight,
  Eye,
  PencilSimple,
  CaretDown,
  CalendarSlash,
  ClipboardText,
  Keyboard,
  UsersThree,
  Plus,
} from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { initialsFor } from '../../server/team-calendar-view';
import { CalendarRoleLabel } from './calendar-role-label';
import { CalendarRoleOrder } from './calendar-role-order';
import { captureExitShell, clearExitShells, statusExitRef } from './exit-shell';
import { useDelayedFeedback } from './use-delayed-feedback';
import { AnimatedDetails } from './animated-details';
import { CalendarTodayAction } from './calendar-mobile-navigator';
import { CalendarPerson } from './calendar-person';
import { CalendarPersonFilter } from './calendar-person-filter';
import { nameMatches } from '@/lib/people/people-filter';
import { personStripe } from '@/lib/people/person-color';
import type { RosterEmployee } from '@/lib/people/roster';
import type { CalendarData } from '../../server/calendar-read';
import type { CalendarReview } from '../../server/calendar-publication';
import type { ClearDraftPreview } from '../../server/draft';
import type { GridShift } from '../../server/grid';
import type { PeriodSummary } from '../../server/periods';
import { calendarHasOpening, reviewHasOpening, reviewedOpeningTarget, type OpeningTarget } from '../../server/calendar-opening-navigation';
import { outsideChanges, scheduleDates } from '../../server/calendar-view';
import { reviewDays } from '../../server/calendar-review-days';
import { compactWeekDate } from '../../server/calendar-navigation';
import { addDays } from '../../server/schedule-view';
import { autoFillSegments } from '../../server/autofill-range';
import { builderDayContext, builderGroups } from '../../server/builder-view';
import { addedOpenings, openingChoices, staffingNeed } from '../../server/opening-choices';
import { newShiftHours, windowsForDate } from '../../server/new-shift-hours';
import { CalendarAssignment } from './calendar-assignment';
import { DayNeedEditor } from './day-need-editor';
import { CalendarHistory, inverseCalendarHistory, type CalendarHistoryEntry, type CalendarHistoryStep } from './calendar-history';
import { CalendarReviewWarnings } from './calendar-review-warnings';
import { CalendarDayNotes } from './calendar-day-notes';
import { CalendarDatePicker } from './calendar-date-picker';
import { buttonClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { CalendarDraftHelp } from './calendar-draft-help';
import { CalendarKeyboardHelp, useCalendarKeyboard, type CalendarKeyCommand } from './calendar-keyboard';
import { CalendarContextMenu, type CalendarCommand, type CalendarMenuTarget } from './calendar-context-menu';
import { CalendarUnavailability } from './calendar-unavailability';
import { ShiftPanel, useShiftPanel } from './shift-panel';
import { CalendarError, Dialog } from './calendar-dialog';
import { api, hoursOf, shiftUrl, type PanelRead, type Prepared, type Selection } from './calendar-api';
import { useCalendarDates } from './use-calendar-dates';
import { useFocusReturn } from './calendar-focus-return';
import { minutesOf, reasonOf } from './assign-picker';
import type { DraftWarning } from '../../server/draft';
import type { ShiftPrecheck } from '../../server/precheck-read';
import { useCalendarSyncNotice } from './calendar-sync-notice';
import styles from './calendar-workspace.module.css';

const media = (query: string) => [
  (callback: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener('change', callback);
    return () => list.removeEventListener('change', callback);
  },
  () => window.matchMedia(query).matches,
] as const;
const [subscribeMobile, mobileSnapshot] = media('(max-width: 700px)');
// Dragging a shift to another person is for a mouse; touch keeps tap editing.
const [subscribeFine, fineSnapshot] = media('(pointer: fine)');
const serverMobileSnapshot = () => false;

// Capture only a surface for removed tiles; details disappear with the node.
function exitSurfaceRef(element: HTMLElement | null) {
  if (!element) return;
  return () => {
    const exit = captureExitShell(element, true);
    if (!exit) return;
    requestAnimationFrame(() => {
      const row = element.closest('tr');
      if (!element.isConnected && (element.tagName !== 'BUTTON' || !row || row.isConnected)) exit();
    });
  };
}
function LaunchEditor({
  shift,
  date,
  roleId,
  personId,
  hours,
}: {
  shift?: GridShift;
  date: string;
  roleId: string;
  personId?: string;
  hours: { start: string; end: string };
}) {
  const panel = useShiftPanel();
  const opened = useRef(false), last = useRef(shift);
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      if (shift) panel.open(shift, personId);
      else panel.openNew(date, { roleId, ...hours });
      return;
    }
    // The server's read replaces the calendar's copy after an instant open.
    if (shift && shift !== last.current) panel.refresh(shift);
    last.current = shift;
  }, [panel, shift, date, roleId, personId, hours]);
  return null;
}
export function CalendarWorkspace({
  data,
  venue,
  locations,
  roles,
  people,
  date,
  view,
  today,
  managementActions,
  self,
  canOrderRoles = false,
}: {
  managementActions?: ReactNode;
  /** The signed-in user's own person record, if they have one, for the Only me filter. */
  self?: string;
  canOrderRoles?: boolean;
  data: CalendarData;
  venue: string;
  locations: { id: string; name: string; accountingPeriodWeeks?: number | null }[];
  roles: { id: string; name: string }[];
  people: RosterEmployee[];
  date: string;
  view: 'month' | 'week';
  today: string;
}) {
  const t = useTranslations('ScheduleCalendar'),
    b = useTranslations('ScheduleBuilder'),
    quick = useTranslations('ScheduleAssignment'),
    grid = useTranslations('ScheduleGrid'),
    recovery = useTranslations('CalendarReviewRecovery'),
    opening = useTranslations('CalendarOpeningNavigation'),
    clip = useTranslations('CalendarClipboard'),
    restoring = useTranslations('CalendarRestore'),
    contextMenu = useTranslations('CalendarContextMenu'),
    unavailability = useTranslations('CalendarUnavailability'),
    historyText = useTranslations('CalendarHistory'),
    autoFill = useTranslations('CalendarAutoFill');
  const locale = useLocale(),
    router = useRouter();
  const [autoFillOpen, setAutoFillOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const morePanel = useRef<HTMLDivElement>(null);
  const moreExit = useRef<() => void>(() => {});
  useLayoutEffect(() => { if (moreOpen) moreExit.current = captureExitShell(morePanel.current) ?? (() => {}); }, [moreOpen]);
  const [chooseAddRole, setChooseAddRole] = useState(false);
  const addShiftButton = useRef<HTMLButtonElement>(null);
  const [autoFillBusy, setAutoFillBusy] = useState(false);
  const [autoFillError, setAutoFillError] = useState('');
  // The picked dates as `start:end`, so a refresh that turns a month into a schedule keeps the choice.
  const [autoFillChoice, setAutoFillChoice] = useState<string | null>(null);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const autoFillInFlight = useRef(false);
  const autoFillButton = useRef<HTMLButtonElement>(null);
  const searchParams = useSearchParams();
  const requestedRole = searchParams.get('role');
  const filter = roles.some(role => role.id === requestedRole) ? requestedRole! : 'all';
  function setFilter(role: string) {
    const query = new URLSearchParams(window.location.search);
    if (role === 'all') query.delete('role'); else query.set('role', role);
    window.history.replaceState(null, '', `/owner/periods?${query}`);
  }
  const mobile = useSyncExternalStore(subscribeMobile, mobileSnapshot, serverMobileSnapshot);
  const actionHost = mobile && typeof document !== 'undefined' ? document.querySelector<HTMLElement>('[data-shell]') : null;
  const canDrag = useSyncExternalStore(subscribeFine, fineSnapshot, serverMobileSnapshot) && !mobile;
  // Find a person (`?q=`) or Only me (`?me=1`) hides person rows only; hours and openings count everyone.
  // Desktop only: a phone has no room for the field, so it shows everyone rather than a filter it cannot clear.
  const personQuery = mobile ? '' : searchParams.get('q') ?? '';
  const me = people.some(p => p.id === self) ? self : undefined;
  const onlyMe = !mobile && !!me && searchParams.get('me') === '1';
  const shown = (person: { id: string; name: string }) => onlyMe ? person.id === me : nameMatches(person.name, personQuery);
  const findParams = { ...(personQuery.trim() ? { q: personQuery } : {}), ...(onlyMe ? { me: '1' } : {}) };
  const [dragging, setDragging] = useState<{ shift: GridShift; personId: string; roleId: string } | null>(null),
    [dropOver, setDropOver] = useState('');
  // A copied or cut shift's hours; the cell it is pasted into gives the person, role and date.
  const [clipboard, setClipboard] = useState<{ cut: boolean; shift: GridShift } | null>(null),
    [removing, setRemoving] = useState<GridShift | null>(null);
  useEffect(() => {
    if (mobile && view === 'week') {
      router.replace('/owner/periods?' + new URLSearchParams({ venue, date, view: 'month', ...(filter === 'all' ? {} : { role: filter }) }), { scroll: false });
    }
  }, [mobile, view, venue, date, filter, router]);
  const [menu, setMenu] = useState<{ target: CalendarMenuTarget; anchor: { x: number; y: number } | DOMRect; keyboard: boolean; trigger: HTMLButtonElement } | null>(null);
  // A struck removed card's Restore / Assign someone else, and a restore waiting on its rules.
  const [removedMenu, setRemovedMenu] = useState<{ shift: GridShift; anchor: { x: number; y: number } | DOMRect; keyboard: boolean; trigger: HTMLButtonElement } | null>(null),
    [restoreBreaks, setRestoreBreaks] = useState<{ shift: GridShift; warnings: DraftWarning[] } | null>(null);
  const [noteFocus, setNoteFocus] = useState(date);
  const [selection, setSelection] = useState<Selection | null>(null),
    [timeOff, setTimeOff] = useState<(Selection & { kind: string; person: string }) | null>(null),
    [adding, setAdding] = useState(false),
    // The open-position group (role and hours) being edited or removed in the day dialog.
    [openingAction, setOpeningAction] = useState<{ key: string; kind: 'edit' | 'remove' } | null>(null);
  // The person and first day the Mark unavailable dialog is open for;
  // `available` is its reverse, Mark available.
  const [unavailableFor, setUnavailableFor] = useState<{ personId: string; date: string; available: boolean } | null>(null);
  const [demandChoice, setDemandChoice] = useState<GridShift | null>(null);
  const [prepared, setPrepared] = useState<{
    read: PanelRead;
    selection: Selection;
  } | null>(null);
  const panelRead = useRef(0);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNoticeText] = useState('');
  const [autoFillResult, setAutoFillResult] = useState<{ from: string; to: string; assigned: number; unfilled: number } | null>(null);
  const setNotice = useCallback((text: string) => { setNoticeText(text); setAutoFillResult(null); }, []);
  const busyFeedback = useDelayedFeedback(busy);
  const autoFillFeedback = useDelayedFeedback(autoFillBusy);
  const history = useMemo(() => ({ current: new CalendarHistory<Record<string, unknown>>() }), [venue]);
  const [, setHistoryVersion] = useState(0);
  const [historyConfirm, setHistoryConfirm] = useState<{ rules: string; resolve: (value: boolean) => void } | null>(null);
  const updateHistory = () => setHistoryVersion(version => version + 1);
  function recordHistory(body: unknown, label: string) {
    const recorded = (body as { history?: { id?: string; steps?: CalendarHistoryStep<Record<string, unknown>>[] } } | null)?.history;
    const steps = recorded?.steps;
    // An untracked write makes older inverses unsafe to offer.
    if (recorded?.id && steps) history.current.record({ id: recorded.id, label, steps });
    else if (!recorded?.id || !steps) history.current.clear();
    updateHistory();
  }
  useEffect(() => () => history.current.clear(), [history]);
  useEffect(() => {
    const renew = () => {
      if (history.current.undo || history.current.redo) void fetch('/api/owner/calendar/history/lease', { method: 'POST' }).catch(() => {});
    };
    const timer = window.setInterval(renew, 12 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [history]);
  const sync = useCalendarSyncNotice(venue);
  const [review, setReview] = useState<CalendarReview | null>(null),
    [action, setAction] = useState<'publish' | 'discard'>('publish'),
    [ack, setAck] = useState(false);
  const [clearing, setClearing] = useState<ClearDraftPreview | null>(null);
  // Show changes: client-only emphasis of the draft's differences in the grid.
  const [showChanges, setShowChanges] = useState(false);
  const changesToggle = useRef<HTMLButtonElement>(null);
  const jumpDay = useRef<string | null>(null);
  const [reviewStale, setReviewStale] = useState(false),
    [refreshingReview, setRefreshingReview] = useState(false),
    [reviewNotice, setReviewNotice] = useState('');
  const refreshReviewButton = useRef<HTMLButtonElement>(null);
  const reviewSummary = useRef<HTMLParagraphElement>(null);
  const reviewFocus = useRef<'refresh' | 'summary' | null>(null);
  useEffect(() => {
    if (busy || !reviewFocus.current) return;
    const target = reviewFocus.current === 'refresh'
      ? refreshReviewButton.current
      : reviewSummary.current;
    target?.focus();
    reviewFocus.current = null;
  }, [busy, reviewStale, reviewNotice]);
  const openingRequest = useRef(0);
  const [openingPending, setOpeningPending] = useState<{
    target: OpeningTarget; previousData: CalendarData; description: string;
  } | null>(null);
  const [openingFailed, setOpeningFailed] = useState(false);
  const [locatedOpening, setLocatedOpening] = useState<OpeningTarget | null>(null);
  const openingRetry = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (openingFailed) openingRetry.current?.focus(); }, [openingFailed]);
  function cancelOpening() {
    openingRequest.current++;
    setOpeningPending(null);
    setLocatedOpening(null);
    setOpeningFailed(false);
    setError('');
    setNotice('');
  }
  useEffect(() => {
    const requests = openingRequest;
    const cancel = () => { requests.current++; setOpeningPending(null); setLocatedOpening(null); setNotice(''); };
    window.addEventListener('popstate', cancel);
    return () => { requests.current++; window.removeEventListener('popstate', cancel); };
  }, []);
  const table = useRef<HTMLTableElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  function scrollToDay(day: string) {
    const grid = scroller.current;
    const column = grid?.querySelector<HTMLElement>(`thead th[data-day="${day}"]`);
    const name = grid?.querySelector('th');
    if (grid && column && name) grid.scrollLeft = column.offsetLeft - name.getBoundingClientRect().width;
  }
  function returnToToday() {
    if (!days.includes(today)) { navigate(today, view); return; }
    scrollToDay(today);
  }
  useEffect(() => {
    if (!openingPending || data === openingPending.previousData || date !== openingPending.target.date) return;
    const request = openingRequest.current;
    const frame = requestAnimationFrame(() => {
      if (request !== openingRequest.current) return;
      const { target, description } = openingPending;
      setOpeningPending(null);
      const cell = [...(table.current?.querySelectorAll<HTMLButtonElement>('[data-opening-date]') ?? [])]
        .find(button => button.dataset.openingDate === target.date && button.dataset.openingRole === target.roleId);
      if (!calendarHasOpening(data, target) || !cell || cell.disabled) {
        setError(opening('changed'));
        setOpeningFailed(true);
        setNotice('');
        return;
      }
      setLocatedOpening(target);
      cell.focus();
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      setNotice(opening('located', { opening: description }));
    });
    return () => cancelAnimationFrame(frame);
  }, [data, date, openingPending, opening]);

  useEffect(() => {
    const grid = scroller.current;
    if (!grid) return;
    const frame = grid.parentElement!;
    const updateEdges = () => {
      frame.dataset.scrollLeft = String(grid.scrollLeft > 1);
      frame.dataset.scrollRight = String(grid.scrollLeft + grid.clientWidth < grid.scrollWidth - 1);
      // Overlay scrollbars may not consume layout space; reserve their styled track too.
      frame.style.setProperty('--scrollbar-bottom', `${Math.max(9, grid.offsetHeight - grid.clientHeight - grid.clientTop)}px`);
      frame.style.setProperty('--scrollbar-right', `${Math.max(9, grid.offsetWidth - grid.clientWidth - grid.clientLeft)}px`);
      const nameCell = grid.querySelector('th');
      if (nameCell) frame.style.setProperty('--name-width', `${nameCell.getBoundingClientRect().width}px`);
    };
    const observer = new ResizeObserver(updateEdges);
    observer.observe(grid);
    if (table.current) observer.observe(table.current);
    grid.addEventListener('scroll', updateEdges, { passive: true });
    updateEdges();
    return () => {
      observer.disconnect();
      grid.removeEventListener('scroll', updateEdges);
    };
  }, []);

  const returnFocus = useRef<HTMLElement | null>(null);
  const returnCell = useRef<HTMLTableCellElement | null>(null);
  const currentFocusScope = `${venue}:${date}:${view}:${filter}`;
  const { restoreFocus, restoreSoon, restoreAfterRefresh, captureFocus, cancelRestore } = useFocusReturn({ returnFocus, returnCell, data, currentFocusScope, focusCurrent: () => keyboard.focusCurrent() });
  function closeReview() {
    setReview(null);
    setError('');
    restoreSoon();
  }
  // Publishing still goes through the dialog: its token and lock are the write (ADR 0042).
  function viewInCalendar() {
    setReview(null);
    setError('');
    setShowChanges(true);
    requestAnimationFrame(() => { if (changesToggle.current) changesToggle.current.focus(); else restoreFocus(); });
  }
  function closeSelection() {
    setDemandChoice(null);
    setOpeningAction(null);
    setSelection(null);
    restoreSoon();
  }
  function closeEditor() {
    panelRead.current++;
    setPrepared(null);
    restoreAfterRefresh();
    restoreSoon();
  }
  const [visibleMonth, setVisibleMonth] = useState<string | null>(null);
  const { days, from, to } = scheduleDates(date, view);
  // Leave only the remainder of the visible date area after the last column.
  // This lets the last date remain reachable without stopping mid-column.
  useLayoutEffect(() => {
    const grid = scroller.current, table = grid?.querySelector('table');
    if (!mobile || !grid || !table) return;
    const measure = () => {
      const rail = table.querySelector('thead th')?.getBoundingClientRect().width ?? 0;
      const dayWidth = table.querySelector('thead th[data-day]')?.getBoundingClientRect().width ?? 0;
      if (!dayWidth) return;
      grid.style.setProperty('--calendar-rail', `${rail}px`);
      table.style.marginRight = `${Math.max(0, grid.clientWidth - rail) % dayWidth}px`;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    measure();
    return () => { observer.disconnect(); grid.style.removeProperty('--calendar-rail'); table.style.removeProperty('margin-right'); };
  }, [mobile, view, days.length]);
  // The month grid holds weeks on both sides of its date (today unless one was picked)
  // and opens with that date as the first day in view, on desktop and phones alike
  // (owner, 2026-10-27). Only on navigation, never on a data refresh, so it does not
  // take the scroll away from someone mid-edit; again once the phone layout applies.
  useEffect(() => {
    const grid = scroller.current;
    if (view !== 'month' || !grid) return;
    const column = grid.querySelector<HTMLElement>(`thead th[data-day="${date}"]`);
    const name = grid.querySelector('th');
    grid.scrollLeft = column && name ? column.offsetLeft - name.getBoundingClientRect().width : 0;
  }, [venue, date, view, mobile]);
  // The month grid runs across month ends, so its label follows the first day
  // column in view rather than the month that was picked.
  useEffect(() => {
    const grid = scroller.current;
    if (view !== 'month' || !grid) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const edge = grid.querySelector('th')?.getBoundingClientRect().right ?? grid.getBoundingClientRect().left;
      const first = [...grid.querySelectorAll<HTMLElement>('thead th[data-day]')].find(th => th.getBoundingClientRect().right > edge + 8);
      setVisibleMonth(first?.dataset.day?.slice(0, 7) ?? null);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    grid.addEventListener('scroll', onScroll, { passive: true });
    return () => { grid.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame); };
  }, [venue, date, view]);
  // After the effects above, so a jump to a changed date wins over the opening date's column.
  useEffect(() => {
    const day = jumpDay.current, grid = scroller.current;
    if (!day || !grid || !days.includes(day)) return;
    jumpDay.current = null;
    const column = grid.querySelector<HTMLElement>(`thead th[data-day="${day}"]`);
    const name = grid.querySelector('th');
    if (column && name) grid.scrollLeft = column.offsetLeft - name.getBoundingClientRect().width;
  });
  // A one-location business may show who works instead of when.
  const display = data.display;
  const names = display === 'names_all_day' || display === 'names_in_slots';
  const fullShifts = useMemo(() => [...data.periods.flatMap((p) => p.shifts), ...(data.demand ?? [])], [data]);
  // A new version renumbers shifts, so the held shift is found again by what it is.
  const held = clipboard && {
    ...clipboard,
    shift: fullShifts.find((s) => s.id === clipboard.shift.id)
      ?? fullShifts.find((s) => s.date === clipboard.shift.date && s.roleId === clipboard.shift.roleId && s.employeeId === clipboard.shift.employeeId
        && s.startTime === clipboard.shift.startTime && s.endTime === clipboard.shift.endTime)
      ?? clipboard.shift,
  };
  const visible = useMemo(() => fullShifts.filter((s) => s.date >= from && s.date <= to), [fullShifts, from, to]);
  // Someone gone before the first day in view has no row to plan on, unless a shift in view is theirs (ADR 0061).
  const { groups } = builderGroups(people.filter((p) => !p.leftOn || p.leftOn > from || visible.some((s) => s.employeeId === p.id)), visible, roles, filter, locale);
  // Include known roles with no employees yet: managers can still add open demand.
  for (const role of roles.filter((r) => filter === 'all' || filter === r.id))
    if (!groups.some((g) => g.id === role.id))
      groups.push({ ...role, people: [] });
  groups.sort((a, c) => {
    const ai = roles.findIndex(role => role.id === a.id), ci = roles.findIndex(role => role.id === c.id);
    return (ai < 0 ? Infinity : ai) - (ci < 0 ? Infinity : ci) || a.name.localeCompare(c.name, locale);
  });
  const roster = groups
    .flatMap((g) => g.people)
    .sort((a, c) => a.name.localeCompare(c.name, locale));
  const initials = initialsFor(roster.map((p) => {
    const split = p.name.lastIndexOf(' ');
    return { id: p.id, firstName: split < 0 ? p.name : p.name.slice(0, split), lastName: split < 0 ? '' : p.name.slice(split + 1) };
  }), locale);
  const hoursFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const scoped = visible.filter((s) => filter === 'all' || s.roleId === filter);
  const outside = outsideChanges(data.changes, from, to, filter);
  const highlight = showChanges && data.changes.length > 0;
  const periodFor = (day: string) =>
    data.periods.find((p) => p.startDate <= day && p.endDate >= day);
  const { format, periodLabel } = useCalendarDates();
  // The picker marks the month in view, as the heading names it.
  const pickerDate = view === 'month' && visibleMonth ? `${visibleMonth}-01` : date;
  // A public holiday's name, or the §53 shortened day's, under the date.
  const payroll = useTranslations('OwnerPayroll');
  const holidayName = (day: string) => {
    const key = data.holidays.find((h) => h.date === day)?.key;
    return key ? payroll(`holiday.${key}`) : data.shortenedDays.includes(day) ? t('shortenedDay') : null;
  };
  const heading =
    view === 'month'
      ? format(`${visibleMonth ?? date.slice(0, 7)}-01`, { month: 'long', year: 'numeric' })
      : `${format(from)} – ${format(to)}`;
  const reviewPeriods = [...(review?.periods ?? [])].filter(period =>
    period.diff.added.length || period.diff.changed.length || period.diff.removed.length || (period.opened?.length ?? period.diff.unfilled.length - period.openBefore) || period.diff.noted.length,
  ).sort((a, b) => a.startDate.localeCompare(b.startDate));
  function navigate(nextDate: string, nextView = view, nextVenue = venue, nextRole = filter) {
    cancelRestore();
    cancelOpening();
    // The address already names this date after scrolling away from it, so going there
    // again changes no URL and would not move the grid: scroll back to it instead.
    if (view === 'month' && nextView === view && nextVenue === venue && nextRole === filter && nextDate === date) {
      scrollToDay(date);
      return;
    }
    router.push(
      `/owner/periods?${new URLSearchParams({ venue: nextVenue, date: nextDate, view: nextView, ...(nextRole === 'all' ? {} : { role: nextRole }), ...findParams })}`,
      { scroll: false },
    );
  }
  function showNextChange() {
    const target = outside.next;
    if (!target) return;
    if (filter !== 'all' && target.roleId !== filter) setFilter('all');
    jumpDay.current = target.date;
    if (target.date < from || target.date > to) navigate(target.date, view, venue, 'all');
    setNotice(t('changeShown', { date: format(target.date) }));
  }
  function step(delta: number) {
    if (view === 'week') navigate(addDays(date, delta * 7));
    else {
      // From the month in view, which scrolling may have moved past the picked one.
      const next = new Date(`${visibleMonth ?? date.slice(0, 7)}-01T12:00:00Z`);
      next.setUTCMonth(next.getUTCMonth() + delta, 1);
      navigate(next.toISOString().slice(0, 10));
    }
  }
  const errorCopy = (code: string) =>
    code === 'review_stale' ? recovery('stale') : t(
      [
        'calendar_busy',
        'invalid_request',
        'review_unavailable',
      ].includes(code)
        ? code
        : 'error',
    );
  function closeAutoFill() {
    setAutoFillOpen(false);
    requestAnimationFrame(() => autoFillButton.current?.focus());
  }
  // The person picks dates; which schedule state they are in decides the writes.
  async function runAutoFill(choice: { startDate: string; endDate: string; period?: PeriodSummary }) {
    if (autoFillInFlight.current) return;
    autoFillInFlight.current = true;
    setAutoFillBusy(true); setAutoFillError(''); setNotice('');
    let created = false;
    try {
      const listed = await api('/api/owner/periods') as { periods: PeriodSummary[] };
      const segments = autoFillSegments(choice.startDate, choice.endDate, venue, listed.periods, locations.find(location => location.id === venue)?.accountingPeriodWeeks ?? null);
      let assignedCount = 0, unfilledCount = 0;
      for (const segment of segments) {
        let period = segment.period;
        if (!period) {
          period = (await api('/api/owner/periods', { locationId: venue, startDate: segment.startDate, endDate: segment.endDate }) as { period: PeriodSummary }).period;
          created = true;
        }
        let id = period.id;
        if (period.status === 'published') {
          const next = await api(`/api/owner/periods/${encodeURIComponent(id)}/versions`, {}) as { period: PeriodSummary };
          id = next.period.id; created = true;
        }
        const result = await api(`/api/owner/periods/${encodeURIComponent(id)}/generate`, { mode: 'fill', range: { startDate: segment.startDate, endDate: segment.endDate } }) as { assignedCount: number; unfilled: unknown[] };
        assignedCount += result.assignedCount; unfilledCount += result.unfilled.length;
        created = true;
      }
      closeAutoFill();
      const from = format(choice.startDate, { day: 'numeric', month: 'short', year: 'numeric' });
      const to = format(choice.endDate, { day: 'numeric', month: 'short', year: 'numeric' });
      setNotice(autoFill('resultFor', { from, to, result: autoFill('result', { assigned: assignedCount, unfilled: unfilledCount }) }));
      setAutoFillResult({ from, to, assigned: assignedCount, unfilled: unfilledCount });
      router.refresh();
    } catch (e) {
      setAutoFillError(autoFill(e instanceof Error && e.message === 'period_overlap' ? 'overlap' : 'failure'));
      if (created) router.refresh();
    } finally { autoFillInFlight.current = false; setAutoFillBusy(false); }
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError(errorCopy(e instanceof Error ? e.message : 'error'));
    } finally {
      setBusy(false);
    }
  }
  function historyLabel(entry: CalendarHistoryEntry<Record<string, unknown>>, direction: 'undo' | 'redo') {
    const operation = direction === 'undo' ? inverseCalendarHistory(entry) : entry;
    if (operation.steps.length !== 1) {
      const destination = operation.steps.find(step => !step.before && step.after?.employeeId)?.after;
      const source = operation.steps.find(step => step.before?.employeeId && !step.after)?.before;
      if (destination && source) {
        const name = people.find(person => person.id === destination.employeeId)?.name ?? t('unassigned');
        const timeZone = data.periods.find(period => period.id === destination.periodId)?.timeZone ?? data.periods[0]?.timeZone ?? 'UTC';
        const time = [destination.startsAt, destination.endsAt].map(value =>
          new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(String(value)))
        ).join('–');
        return historyText('move', { name, time });
      }
      return historyText('multiple', { count: operation.steps.length });
    }
    const { before, after } = operation.steps[0];
    const snapshot = after ?? before;
    if (!snapshot) return entry.label;
    const personId = (after?.employeeId ?? before?.employeeId) as string | null;
    const name = people.find(person => person.id === personId)?.name ?? t('unassigned');
    const time = [snapshot.startsAt, snapshot.endsAt].map(value =>
      new Intl.DateTimeFormat(locale, { timeZone: data.periods.find(period => period.id === snapshot.periodId)?.timeZone ?? data.periods[0]?.timeZone ?? 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(String(value)))
    ).join('–');
    if (!before) return historyText('restoration', { name, time });
    if (!after) return historyText('removal', { name, time });
    if (before.employeeId !== after.employeeId) return after.employeeId
      ? historyText('assignment', { name, time }) : historyText('unassign', { name, time });
    return historyText('edit', { name, time });
  }
  async function applyHistory(direction: 'undo' | 'redo') {
    const entry = history.current[direction];
    if (!entry || busy) return;
    setBusy(true);
    setError('');
    try {
      const success = await history.current.apply(direction, async operation => {
        let acknowledge: DraftWarning[] = [];
        for (;;) {
          const response = await fetch('/api/owner/calendar/history', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [operation.id], direction, acknowledge }),
          });
          const result = await response.json() as { error?: string; warnings?: DraftWarning[] };
          if (response.ok) return true;
          if (result.error === 'candidate_unavailable' && result.warnings?.length && !acknowledge.length) {
            const rules = result.warnings.map(warning => grid(`reason_${reasonOf[warning]}`)).join(', ');
            const accepted = await new Promise<boolean>(resolve => setHistoryConfirm({ rules, resolve }));
            if (accepted) { acknowledge = result.warnings; continue; }
          }
          return false;
        }
      });
      if (success) setNotice(historyText(direction === 'undo' ? 'undone' : 'redone', { action: historyLabel(entry, direction) }));
      else setError(historyText('refused'));
      router.refresh();
    } catch {
      setError(historyText('refused'));
    } finally {
      updateHistory();
      setBusy(false);
    }
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], dialog[open], [role="dialog"]')) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      void applyHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });
  // A shift opens on the click's frame, on the calendar's own read of its period.
  // The fresh read that used to come first follows and replaces it,
  // or closes the panel with the reason when the shift has gone meanwhile.
  // Opening still writes nothing; every write is checked on the server as before.
  async function edit(shift: GridShift, s: Selection) {
    if (busy) return;
    cancelOpening();
    if (!selection) {
      captureFocus();
    }
    const fresh = () => api(`/api/owner/calendar/edit?${new URLSearchParams({ venue, date: s.date, shiftId: shift.id })}`) as Promise<Prepared>;
    const period = periodFor(s.date);
    if (!period || !['draft', 'published'].includes(period.status) || !period.shifts.some((p) => p.id === shift.id)) {
      await run(async () => {
        const read = await fresh();
        setSelection(null);
        setPrepared({ read, selection: s });
      });
      return;
    }
    const request = ++panelRead.current;
    setError('');
    setNotice('');
    setSelection(null);
    setPrepared({
      read: { period, shiftId: shift.id, grid: { timeZone: period.timeZone, minDailyRestHours: period.minDailyRestHours, weeks: [{ days: [{ shifts: period.shifts }] }] } },
      selection: s,
    });
    try {
      const read = await fresh();
      if (request === panelRead.current) setPrepared({ read, selection: s });
    } catch (e) {
      if (request !== panelRead.current) return;
      panelRead.current++;
      setPrepared(null);
      setError(errorCopy(e instanceof Error ? e.message : 'error'));
      restoreSoon();
    }
  }
  // A drop is the panel's Reassign: one assignment write on a draft
  // day, after its precheck; a rule break or an ineligible person opens the
  // panel on that person instead. A published day has no draft to precheck and
  // must not get one for a drop that may be cancelled, so it opens
  // the panel preselected; its Reassign prepares the draft when submitted.
  async function move(from: NonNullable<typeof dragging>, personId: string, cell: HTMLTableCellElement) {
    const person = people.find((p) => p.id === personId);
    if (!person) return;
    cancelOpening();
    returnFocus.current = null;
    returnCell.current = cell;
    const s = { date: from.shift.date, roleId: from.roleId, personId };
    await run(async () => {
      const input = { venue, date: s.date, shiftId: from.shift.id };
      const read: Prepared = await api(`/api/owner/calendar/edit?${new URLSearchParams(input)}`);
      if (read.period.status !== 'draft') {
        setPrepared({ read, selection: s });
        return;
      }
      const url = shiftUrl({ periodId: read.period.id, shiftId: read.shiftId! });
      const { precheck }: { precheck: ShiftPrecheck } = await api(`${url}/precheck`);
      if (precheck.results[personId] !== null) {
        setPrepared({ read, selection: s });
        return;
      }
      try {
        const result = await api(`${url}/assignment`, { employeeId: personId });
        recordHistory(result, historyText('assignment', { name: person.name, time: hoursOf(from.shift) }));
      } catch (e) {
        // Only a concurrent edit can make the write disagree with its precheck:
        // the refusal names the rule, so the panel opens on the person to confirm it.
        if ((e as Error).message !== 'candidate_unavailable') throw e;
        setPrepared({ read, selection: s });
        return;
      }
      setNotice(grid('editAssigned', { name: person.name }));
      restoreAfterRefresh();
      router.refresh();
    });
  }
  // The shift's id in the draft a write goes to: a draft shift is its own, a
  // published one is copied into the next version first. Null once it is gone.
  async function draftTarget(shift: GridShift): Promise<{ periodId: string; shiftId: string } | null> {
    const period = periodFor(shift.date);
    if (period?.status === 'draft') return { periodId: period.id, shiftId: shift.id };
    const next: Prepared = await api('/api/owner/calendar/edit', { venue, date: shift.date, shiftId: shift.id });
    return next.shiftId ? { periodId: next.period.id, shiftId: next.shiftId } : null;
  }
  // Clipboard and Delete keys from the grid. Only a live tile is
  // copied, cut or deleted; any person cell takes a paste.
  function command(kind: CalendarKeyCommand, button: HTMLButtonElement) {
    if (kind === 'clear') {
      if (!clipboard) return false;
      setClipboard(null);
      setNotice('');
      return true;
    }
    const cell = button.closest<HTMLTableCellElement>('td[data-calendar-cell]');
    const [roleId, personId, day] = cell?.dataset.calendarCell?.split(':') ?? [];
    if (!cell || !day) return false;
    const shift = visible.find((s) => s.id === button.dataset.shiftId);
    return clipboardCommand(kind, shift ? { kind: 'shift', shift, roleId, personId, day } : { kind: 'cell', roleId, personId, day }, cell);
  }
  // The keyboard and the context menu share this: the target names
  // the shift and the cell, whose tile Delete returns focus to.
  function clipboardCommand(kind: Exclude<CalendarKeyCommand, 'clear'>, target: CalendarMenuTarget, cell: HTMLTableCellElement) {
    if (target.personId === 'open' || target.roleId === 'unassigned-role') return false;
    if (kind === 'paste') {
      if (!held) return false;
      void paste(held, target, cell);
      return true;
    }
    if (target.kind !== 'shift') return false;
    const { shift } = target;
    if (kind === 'remove') {
      cancelOpening();
      returnFocus.current = cell.querySelector<HTMLButtonElement>(`button[data-shift-id="${shift.id}"]`);
      returnCell.current = cell;
      setRemoving(shift);
      return true;
    }
    setError('');
    setClipboard({ cut: kind === 'cut', shift });
    setNotice(clip(kind, { time: hoursOf(shift) }));
    return true;
  }
  // A paste is one write: the server creates the position and assigns the
  // cell's person together, or refuses both and names the rule. A cut then
  // deletes the original; onto the same day and role it is a drop instead.
  async function paste({ cut, shift }: NonNullable<typeof held>, to: { roleId: string; personId: string; day: string }, cell: HTMLTableCellElement) {
    const person = people.find((p) => p.id === to.personId);
    if (!person) return;
    if (cut && shift.date === to.day) {
      if (shift.employeeId === to.personId) return;
      setClipboard(null);
      await move({ shift, personId: shift.employeeId!, roleId: shift.roleId }, to.personId, cell);
      return;
    }
    cancelOpening();
    returnFocus.current = null;
    returnCell.current = cell;
    const values = { time: hoursOf(shift), name: person.name, date: format(to.day) };
    await run(async () => {
      const original = cut ? await draftTarget(shift) : null;
      if (cut && !original) { setError(clip('changed')); return; }
      const destination = original ? periodFor(to.day) : undefined;
      const destinationPeriodId = original ? destination?.status === 'draft' ? destination.id
        : (await api('/api/owner/calendar/edit', { venue, date: to.day }) as Prepared).period.id : undefined;
      const response = await fetch(original ? '/api/owner/calendar/cut' : '/api/owner/calendar/assignment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(original ? {
          venue,
          source: { ...original, employeeId: shift.employeeId, roleId: shift.roleId, startsAt: new Date(shift.startsAt).toISOString(), endsAt: new Date(shift.endsAt).toISOString() },
          destination: { periodId: destinationPeriodId, date: to.day, employeeId: to.personId, roleId: shift.roleId, start: shift.startTime, end: shift.endTime },
        } : { venue, date: to.day, employeeId: to.personId, roleId: shift.roleId, start: shift.startTime, end: shift.endTime, atomic: true }),
      });
      const result: { error?: string; warnings?: DraftWarning[] } = await response.json();
      if (!response.ok) {
        setError(result.error === 'candidate_unavailable'
          ? clip('refused', { ...values, rules: result.warnings!.map((w) => grid(`reason_${reasonOf[w]}`)).join(', ') })
          : result.error === 'shift_overlap' ? clip('overlap', values)
          : result.error === 'shift_in_past' ? clip('past')
          : result.error === 'changed' ? clip('changed')
          : errorCopy(result.error ?? 'error'));
      } else {
        if (original) setClipboard(null);
        recordHistory(result, historyText(original ? 'edit' : 'assignment', { name: person.name, time: hoursOf(shift) }));
        setNotice(clip(original ? 'moved' : 'pasted', values));
        restoreAfterRefresh();
      }
      // Preparing the day may have started a draft even when the paste was refused.
      router.refresh();
    });
  }
  function closeRemove() {
    setRemoving(null);
    setError('');
    restoreSoon();
  }
  // Deleting always asks first, as it does in the shift panel.
  async function applyRemove() {
    const shift = removing;
    if (!shift) return;
    await run(async () => {
      const target = await draftTarget(shift);
      if (!target) { setError(clip('changed')); return; }
      const result = await api(`${shiftUrl(target)}${shift.isOpen ? '?expectedOpen=1' : ''}`, undefined, 'DELETE');
      recordHistory(result, historyText('removal', { name: shift.employeeName ?? t('unassigned'), time: hoursOf(shift) }));
      setRemoving(null);
      setNotice(clip('removed'));
      returnFocus.current = null;
      restoreAfterRefresh();
      router.refresh();
    });
  }
  // One write edits added positions or removes them; with none
  // added, removal deletes one real opening and leaves the need as demand.
  // A published day gets its draft first. The observed group travels with
  // the write so concurrent changes are refused.
  const addPosition = useRef<HTMLButtonElement>(null), focusAdd = useRef<CalendarData | null>(null);
  useEffect(() => {
    if (!focusAdd.current || focusAdd.current === data) return;
    focusAdd.current = null;
    addPosition.current?.focus();
  }, [data]);
  function closeOpeningAction(key: string, kind: 'edit' | 'remove') {
    setOpeningAction(null);
    setError('');
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`dialog[open] [data-opening-action="${kind}:${key}"]`)?.focus());
  }
  async function changeOpenings(s: GridShift, open: number, added: number, value: { start: string; end: string; breakMinutes: number; count: number }) {
    await run(async () => {
      const ready: Prepared = await api('/api/owner/calendar/edit', { venue, date: s.date });
      try {
        const result = await api('/api/owner/calendar/positions', {
          periodId: ready.period.id, roleId: s.roleId,
          startsAt: new Date(s.startsAt).toISOString(), endsAt: new Date(s.endsAt).toISOString(),
          open, added, demandBreaks: visible.filter(shift => shift.staffingDemand && shift.isOpen
            && shift.roleId === s.roleId && shift.startsAt === s.startsAt && shift.endsAt === s.endsAt)
            .map(shift => shift.breakMinutes ?? 0), expected: visible.filter(shift => !shift.staffingDemand && shift.isOpen
            && shift.roleId === s.roleId && shift.startsAt === s.startsAt && shift.endsAt === s.endsAt)
            .map(shift => ({ lineageId: shift.lineageId, breakMinutes: shift.breakMinutes ?? 0,
              isManualOverride: shift.isManualOverride, note: shift.note ?? null })), ...value,
        }, 'PATCH');
        recordHistory(result, historyText(value.count ? 'edit' : 'removal', { name: t('unassigned'), time: `${value.start}–${value.end}` }));
        setOpeningAction(null);
        setNotice(value.count ? t('saved') : added ? t('openingsRemoved', { count: added }) : t('staffingOpeningRemoved'));
        focusAdd.current = data;
      } catch (e) {
        const code = e instanceof Error ? e.message : '';
        if (code !== 'changed' && code !== 'invalid_request') throw e;
        if (code === 'changed') { setOpeningAction(null); focusAdd.current = data; }
        setError(t(code === 'changed' ? 'openingsChanged' : 'openingsInvalid'));
      }
      // Preparing the day may have started a draft even when the write was refused.
      router.refresh();
    });
  }
  function closeRestore() {
    setRestoreBreaks(null);
    setError('');
    restoreSoon();
  }
  // One write puts the published shift back in the draft, with its holder or
  // open; a rule break asks "Restore anyway" first, as an assignment does.
  async function restoreShift(shift: GridShift, open: boolean, acknowledge: DraftWarning[] = []) {
    cancelOpening();
    const values = { time: hoursOf(shift), name: shift.employeeName ?? '', date: format(shift.date) };
    await run(async () => {
      const response = await fetch('/api/owner/calendar/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue, date: shift.date, shiftId: shift.id, expectedEmployeeId: shift.employeeId, open, acknowledge }),
      });
      const result: { error?: string; warnings?: DraftWarning[]; prepared?: Prepared; history?: { id: string; steps: CalendarHistoryStep<Record<string, unknown>>[] } } = await response.json();
      if (result.error === 'candidate_unavailable' && result.warnings?.length) {
        setRestoreBreaks({ shift, warnings: result.warnings });
        return;
      }
      setRestoreBreaks(null);
      if (!response.ok) {
        setError(result.error === 'changed' ? restoring('changed')
          : result.error === 'shift_overlap' ? restoring('overlap', values)
          : result.error === 'unknown_employee' ? restoring('unavailable', values)
          : errorCopy(result.error ?? 'error'));
        if (result.error === 'changed') router.refresh();
        return;
      }
      recordHistory(result, historyText('restoration', { name: shift.employeeName ?? t('unassigned'), time: hoursOf(shift) }));
      router.refresh();
      if (open && !result.prepared) { setError(restoring('pickerUnavailable')); return; }
      // Assign someone else: the person picker opens on the restored opening.
      if (open && result.prepared) {
        setPrepared({ read: result.prepared, selection: { date: shift.date, roleId: shift.roleId } });
        return;
      }
      setNotice(restoring(open ? 'restoredOpen' : 'restored', values));
      returnFocus.current = null;
      restoreAfterRefresh();
    });
  }
  async function openReview(nextAction: 'publish' | 'discard') {
    cancelOpening();
    captureFocus();
    await run(async () => {
      const result = await api(`/api/owner/calendar?venue=${venue}`);
      setAction(nextAction);
      setReview(result.review);
      setReviewStale(false);
      setReviewNotice('');
      setAck(false);
    });
  }
  async function showOpening(period: CalendarReview['periods'][number], shift: CalendarReview['periods'][number]['diff']['unfilled'][number]) {
    if (busy) return;
    cancelOpening();
    const request = openingRequest.current;
    const target = reviewedOpeningTarget(period, shift);
    const description = reviewDescription(shift, period);
    setReview(null);
    setAck(false);
    setReviewStale(false);
    setReviewNotice('');
    setError('');
    const delay = motionMilliseconds(getComputedStyle(document.documentElement).getPropertyValue('--motion-loading-delay'), 150);
    const loadingTimer = window.setTimeout(() => { if (request === openingRequest.current) setNotice(opening('loading')); }, delay);
    try {
      const result = await api(`/api/owner/calendar?venue=${venue}`);
      if (request !== openingRequest.current) return;
      if (!reviewHasOpening(result.review, target)) {
        setError(opening('changed'));
        setOpeningFailed(true);
        setNotice('');
        return;
      }
      setFilter('all');
      setOpeningPending({ target, previousData: data, description });
      router.push(`/owner/periods?${new URLSearchParams({ venue, date: target.date, view })}`, { scroll: false });
      router.refresh();
    } catch {
      if (request !== openingRequest.current) return;
      setError(opening('failed'));
      setOpeningFailed(true);
      setNotice('');
    } finally { window.clearTimeout(loadingTimer); }
  }
  async function refreshReview() {
    if (busy || !review || !reviewStale) return;
    setBusy(true);
    setRefreshingReview(true);
    setError('');
    setAck(false);
    try {
      const result = await api(`/api/owner/calendar?venue=${venue}`);
      setReview(result.review);
      setReviewStale(false);
      setReviewNotice(recovery(result.review.periods.length ? 'updated' : 'empty'));
      reviewFocus.current = 'summary';
      router.refresh();
    } catch {
      setError(recovery('failed'));
      reviewFocus.current = 'refresh';
    } finally {
      setRefreshingReview(false);
      setBusy(false);
    }
  }
  async function applyReview() {
    if (!review || reviewStale) return;
    await run(async () => {
      try {
        await api('/api/owner/calendar', {
          venue,
          token: review.token,
          action,
          acknowledge: ack,
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'review_stale') {
          setReviewStale(true);
          setReviewNotice('');
          setAck(false);
          reviewFocus.current = 'refresh';
        }
        throw error;
      }
      history.current.clear(); updateHistory();
      setReview(null);
      setShowChanges(false);
      setNotice(t(action === 'publish' ? 'published' : 'discarded'));
      if (action === 'publish') sync.start();
      router.refresh();
    });
  }
  // Clear this draft shares the review's lock and token (ADR 0042): the count
  // the owner confirms is the count that is removed, or the clear is refused.
  async function openClear() {
    cancelOpening();
    returnFocus.current = document.activeElement as HTMLElement;
    returnCell.current = null;
    await run(async () => {
      const preview: ClearDraftPreview = await api(`/api/owner/draft?venue=${venue}`);
      if (preview.shifts === 0) setNotice(t('clearEmpty'));
      else setClearing(preview);
    });
  }
  function closeClear() {
    setClearing(null);
    restoreSoon();
  }
  async function applyClear() {
    if (!clearing) return;
    await run(async () => {
      try {
        await api('/api/owner/draft', { venue, token: clearing.token });
      } finally {
        // Stale or not, the sheet behind the box has moved on.
        setClearing(null);
        router.refresh();
      }
      history.current.clear(); updateHistory();
      setNotice(t('cleared'));
    });
  }
  function select(s: Selection) {
    cancelOpening();
    captureFocus();
    setError('');
    setDemandChoice(null);
    setOpeningAction(null);
    setSelection(s);
    setAdding(!s.personId && !visible.some(shift => shift.date === s.date && shift.roleId === s.roleId && shift.isOpen));
  }
  function addShift(roleId: string) {
    cancelOpening();
    setChooseAddRole(false);
    returnFocus.current = addShiftButton.current;
    returnCell.current = null;
    setError(''); setDemandChoice(null); setOpeningAction(null);
    setSelection({ date: date < today ? today : date, roleId });
    setAdding(true);
  }
  // From a person cell's menu, its day dialog or its day-off dialog;
  // the dialogs already hold the cell to return focus to.
  function markUnavailable(personId: string, date: string, available = false) {
    cancelOpening();
    if (!selection && !timeOff) {
      captureFocus();
    }
    setError('');
    setDemandChoice(null);
    setSelection(null);
    setTimeOff(null);
    setUnavailableFor({ personId, date, available });
  }
  // A person-day offers whichever of Mark unavailable and Mark
  // available applies. Approved leave and the person's own "can't work"
  // weekday (ADR 0053) are changed where they were made, so they offer neither.
  function availabilityChoice(personId: string, day: string): 'unavailable' | 'available' | 'leave' | 'weekday' {
    const context = contextFor(personId, day);
    if (context.state === 'leave') return 'leave';
    if (context.state !== 'unavailable') return 'unavailable';
    return data.availability.find((a) => a.employeeId === personId)?.exceptions.some((e) => e.date === day && e.cannot) ? 'weekday' : 'available';
  }
  // The day's choice in a dialog: the action, or one sentence on why there is none.
  function availabilityAction(personId: string, day: string) {
    if (day < today) return null;
    const choice = availabilityChoice(personId, day);
    if (choice === 'leave' || choice === 'weekday') {
      return <p>{unavailability(choice === 'leave' ? 'leaveFixed' : 'weekdayFixed', { name: people.find((p) => p.id === personId)?.name ?? '' })}</p>;
    }
    return (
      <button className={styles.secondaryAction} disabled={busy} onClick={() => markUnavailable(personId, day, choice === 'available')}>
        {unavailability(choice === 'available' ? 'markAvailable' : 'markUnavailable')}
      </button>
    );
  }
  function closeUnavailable() {
    setUnavailableFor(null);
    restoreSoon();
  }
  function commandsFor(target: CalendarMenuTarget): CalendarCommand[] {
    const selection = { date: target.day, roleId: target.roleId, personId: target.personId };
    // The keyboard's clipboard core on the target's cell; starting from
    // the menu's opener lets a paste or Delete hand focus back to the grid.
    function clipboardRun(kind: Exclude<CalendarKeyCommand, 'clear'>) {
      menu?.trigger.focus({ preventScroll: true });
      // eslint-disable-next-line react-hooks/refs -- Called only from a command's run, by the menu click handler.
      const cell = table.current?.querySelector<HTMLTableCellElement>(`td[data-calendar-cell="${target.roleId}:${target.personId}:${target.day}"]`);
      // eslint-disable-next-line react-hooks/refs -- Same deferred command handler.
      if (cell) clipboardCommand(kind, target, cell);
    }
    const pasteCommand: CalendarCommand = {
      id: 'paste', label: contextMenu('paste'), keys: 'Ctrl+V', groupStart: target.kind === 'cell',
      disabled: busy || !held || target.roleId === 'unassigned-role', run: () => clipboardRun('paste'),
    };
    const clipboardCommands: CalendarCommand[] = target.kind === 'cell' ? [pasteCommand] : [
      { id: 'copy', label: contextMenu('copy'), keys: 'Ctrl+C', disabled: busy, groupStart: true, run: () => clipboardRun('copy') },
      { id: 'cut', label: contextMenu('cut'), keys: 'Ctrl+X', disabled: busy, run: () => clipboardRun('cut') },
      pasteCommand,
      { id: 'remove', label: contextMenu('remove'), keys: 'Delete', disabled: busy, danger: true, groupStart: true, run: () => clipboardRun('remove') },
    ];
    const canCreate = people.find(person => person.id === target.personId)?.roleIds.includes(target.roleId) ?? false;
    return [...(target.kind === 'shift' || canCreate ? [{
      id: target.kind === 'shift' ? 'open' : 'new',
      label: contextMenu(target.kind === 'shift' ? 'openShift' : 'newShift'),
      disabled: busy,
      run: () => {
        // Existing flows capture the grid origin before handing focus to their panel.
        menu?.trigger.focus({ preventScroll: true });
        // eslint-disable-next-line react-hooks/refs -- run is invoked only by the menu click handler, never during render.
        if (target.kind === 'shift') void edit(target.shift, selection);
        // eslint-disable-next-line react-hooks/refs -- Same deferred command handler.
        else select(selection);
      },
    }] : []), ...(target.kind === 'cell' ? [availabilityChoice(target.personId, target.day)]
      .filter((choice) => choice === 'unavailable' || choice === 'available').map((choice) => ({
        id: choice, label: unavailability(choice === 'available' ? 'markAvailable' : 'markUnavailable'), disabled: busy || target.day < today,
        run: () => {
          menu?.trigger.focus({ preventScroll: true });
          markUnavailable(target.personId, target.day, choice === 'available');
        },
      })) : []), ...clipboardCommands];
  }
  function changeFor(s: GridShift) {
    return data.changes.find((c) => c.after?.id === s.id);
  }
  // Worked out once per calendar read and view, not on every render: opening a
  // dialog or menu re-renders the grid, and each context reads zoned times.
  const contextFor = useMemo(() => {
    const contexts = new Map<string, ReturnType<typeof builderDayContext>>();
    return (personId: string, day: string) => {
      const key = `${personId}:${day}`;
      let context = contexts.get(key);
      if (!context) {
        context = builderDayContext(
          data.availability.find((a) => a.employeeId === personId),
          day,
          data.periods.find((p) => p.startDate <= day && p.endDate >= day)?.timeZone ?? data.periods[0]?.timeZone ?? 'UTC',
          visible.filter(s => s.date === day && (s.employeeId === personId || people.find(p => p.id === personId)?.roleIds.includes(s.roleId))).map(s => ({ start: new Date(s.startsAt), end: new Date(s.endsAt) })),
        );
        contexts.set(key, context);
      }
      return context;
    };
  }, [data, people, visible]);
  // A whole day off draws as a block: leave or a marked day off solid, a leave
  // request still awaiting approval dashed. Consecutive days of the same kind
  // join into one span; its first day counts the run, past the view if need be.
  const offKind = (c: ReturnType<typeof builderDayContext>) =>
    c.state === 'leave' || c.state === 'unavailable' ? c.state : c.pending ? 'pending' : null;
  function leaveSpan(personId: string, day: string) {
    const kind = offKind(contextFor(personId, day));
    if (!kind) return null;
    const joins = (offset: number) => offKind(contextFor(personId, addDays(day, offset))) === kind;
    const prev = joins(-1), next = joins(1);
    let length = 1;
    if (!prev) while (length < 60 && joins(length)) length++;
    return { kind, position: prev && next ? 'middle' : prev ? 'end' : next ? 'start' : undefined, length };
  }
  function personCell(personId: string, roleId: string, day: string) {
    const holdsRowRole = people.find(p => p.id === personId)?.roleIds.includes(roleId) ?? false;
    const own = visible.filter(
      (s) =>
        s.employeeId === personId &&
        s.date === day,
    );
    const removed = data.changes.filter(
      (c) =>
        c.before?.employeeId === personId &&
        c.before.date === day &&
        (!c.after || c.after.employeeId !== personId),
    );
    const context = contextFor(personId, day);
    const span = leaveSpan(personId, day);
    const describesAvailability = context.state === 'partial' || context.state === 'available';
    const person =
      people.find((p) => p.id === personId)?.name ?? own[0]?.employeeName ?? '';
    const key = `${roleId}:${personId}:${day}`;
    // A row may contain several roles; a drop keeps the shift's own role.
    const droppable = !busy && !span && dragging?.shift.date === day && dragging.personId !== personId
      && people.find(p => p.id === personId)?.roleIds.includes(dragging.shift.roleId);
    const accept = (event: DragEvent) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (dropOver !== key) setDropOver(key);
    };
    const movable = canDrag && !busy && ['draft', 'published'].includes(periodFor(day)?.status ?? '');
    // The empty cell and a day-off block both open the person-day's menu.
    const cellMenu = (event: MouseEvent<HTMLButtonElement>) => {
      if (busy || !canDrag) return;
      event.preventDefault();
      const keyboard = event.button !== 2 || (event.clientX === 0 && event.clientY === 0);
      setMenu({ target: { kind: 'cell', roleId, personId, day }, keyboard, trigger: event.currentTarget,
        anchor: keyboard ? event.currentTarget.getBoundingClientRect() : { x: event.clientX, y: event.clientY } });
    };
    return (
      <td
        key={day} data-calendar-cell={key} data-calendar-date={day} data-today={day === today || undefined}
        data-drop-target={droppable || undefined} data-drop-over={(droppable && dropOver === key) || undefined}
        onDragEnter={droppable ? accept : undefined}
        onDragOver={droppable ? accept : undefined}
        onDragLeave={droppable ? (event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(''); } : undefined}
        onDrop={droppable ? (event) => { event.preventDefault(); setDragging(null); setDropOver(''); void live.current.move(dragging!, personId, event.currentTarget); } : undefined}
      >
        <div className={`${styles.personCell} ${own.length + removed.length + (span ? 1 : 0) > 1 ? styles.multiple : ''}`}>
          <div className={styles.cellContents} tabIndex={-1}>
          {own.map((s) => {
            const time = hoursOf(s);
            const length = b('hours', { hours: hoursFormat.format(minutesOf(s) / 60) });
            const change = changeFor(s) ? t(changeFor(s)!.kind) : '';
            // Still this person's until it is taken, so it stays in their row and counts as assigned.
            const swap = s.swap ? grid(s.swap === 'offered' ? 'swapOffered' : 'swapPending') : '';
            return (
            <button
              key={s.id}
              ref={exitSurfaceRef}
              data-shift-id={s.id}
              data-calendar-focus={`${roleId}:${personId}:${day}:shift:${s.id}`}
              tabIndex={-1}
              disabled={busy}
              draggable={movable || undefined}
              data-dragging={dragging?.shift.id === s.id || undefined}
              data-clipboard={held?.shift.id === s.id ? (held.cut ? 'cut' : 'copy') : undefined}
              onDragStart={movable ? (event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', `${person}, ${format(day)}, ${s.startTime}–${s.endTime}`);
                // Nothing above the grid may change here: a layout shift under the pointer cancels the drag.
                setDragging({ shift: s, personId, roleId: s.roleId });
              } : undefined}
              onDragEnd={() => { setDragging(null); setDropOver(''); }}
              className={`${styles.shift} ${names ? styles.nameShift : ''} ${change ? styles.edited : ''}`}
              style={personStripe(s.employeeColor)}
              title={display === 'names_in_slots' ? `${s.startTime}–${s.endTime}` : undefined}
              aria-label={`${person}${names ? '' : `, ${time}, ${length}`}${change ? `, ${change}` : ''}${swap ? `, ${swap}` : ''}, ${format(day)}${names ? `, ${time}, ${length}` : ''}, ${s.roleName}`}
              onClick={() => live.current.edit(s, { date: day, roleId: s.roleId, personId })}
              onContextMenu={event => {
                if (busy || !canDrag) return;
                event.preventDefault();
                const keyboard = event.button !== 2 || (event.clientX === 0 && event.clientY === 0);
                setMenu({ target: { kind: 'shift', shift: s, roleId, personId, day }, keyboard, trigger: event.currentTarget,
                  anchor: keyboard ? event.currentTarget.getBoundingClientRect() : { x: event.clientX, y: event.clientY } });
              }}
            >
              <span>
                {names ? (
                  person
                ) : (
                  <>
                    {s.startTime}
                    <br />–{s.endTime}
                    {s.endsNextDay ? ' +1' : ''}
                  </>
                )}
              </span>{' '}
              {swap && (
                <small>
                  {s.swap === 'offered' ? <HandPalm size={10} data-offer-marker {...icon} /> : <ArrowsLeftRight size={10} {...icon} />}
                  {swap}
                </small>
              )}
              {!names && <span className={styles.length} data-shift-detail>{length}</span>}{' '}
              {s.roleId !== roleId && <small data-shift-detail title={s.roleName}>{s.roleName}</small>}
              {change && (
                <small className={styles.shiftChange} data-change-marker title={change} aria-hidden>
                  <PencilSimple size={10} {...icon} />
                </small>
              )}
            </button>
            );
          })}
          {removed.map((c) => (
            <button
              key={c.before!.id}
              ref={exitSurfaceRef}
              tabIndex={-1}
              data-calendar-focus={`${roleId}:${personId}:${day}:removed:${c.before!.id}`}
              className={`${styles.shift} ${names ? styles.nameShift : ''} ${styles.removed}`}
              aria-haspopup={c.kind === 'removed' ? 'menu' : undefined}
              // Only a shift the draft dropped is restored; a reassigned one is still in the review.
              onClick={c.kind !== 'removed' ? () => live.current.openReview('publish') : (event) => {
                if (busy) return;
                live.current.cancelOpening();
                returnFocus.current = event.currentTarget;
                returnCell.current = event.currentTarget.closest('td');
                // Enter or Space clicks with no pointer position; the menu then opens under the card.
                const keyboard = event.detail === 0;
                setRemovedMenu({ shift: c.before!, keyboard, trigger: event.currentTarget,
                  anchor: keyboard ? event.currentTarget.getBoundingClientRect() : { x: event.clientX, y: event.clientY } });
              }}
            >
              <s>
                {names ? (
                  person
                ) : (
                  <>
                    {c.before!.startTime}
                    <br />–{c.before!.endTime}
                  </>
                )}
              </s>{' '}
              <small>{t('removed')}</small>
            </button>
          ))}
          {span && (<>
            <button type="button" tabIndex={-1} disabled={busy} data-calendar-focus={`${roleId}:${personId}:${day}:time-off`} aria-label={`${b(span.kind)}: ${person}, ${format(day)}`} aria-describedby={context.state === 'partial' ? `availability-${key}` : undefined} title={`${b(span.kind)}: ${person}, ${format(day)}${context.state === 'partial' ? ` · ${b('availableHoursLabel')} ${context.windows}` : ''}`} onClick={event => { returnFocus.current = event.currentTarget; returnCell.current = event.currentTarget.closest('td'); setTimeOff({ date: day, roleId, personId, kind: span.kind, person }); }} onContextMenu={cellMenu} className={styles.leave} data-span={span.position} data-pending={span.kind === 'pending' || undefined}>
              <CalendarSlash size={16} data-time-off-marker {...icon} />
              <span className={styles.leaveLabel} aria-hidden>{b(span.kind)}</span>
              {span.position === 'start' && <b aria-hidden>{t('days', { count: span.length })}</b>}
              <span className="sr-only">{b(span.kind)}</span>
            </button>
            {context.state === 'partial' && <small id={`availability-${key}`} className="sr-only">{b('availableHoursLabel')} {context.windows}</small>}
          </>)}
          </div>
          {!span && context.state && (
            <small
              id={describesAvailability ? `availability-${key}` : undefined}
              className={styles.context}
              title={context.state === 'available' ? b('employeeMarkedAvailable') : undefined}
            >
              {context.state === 'available' && <span className="sr-only">{b('employeeMarkedAvailable')}</span>}
              {context.state === 'partial'
                ? <><span className="sr-only">{b('availableHoursLabel')} </span>{context.windows}</>
                : <span aria-hidden={context.state === 'available' || undefined}>{b(context.state)}</span>}
            </small>
          )}
          {own.length + removed.length + (span ? 1 : 0) > 1 && <span className={styles.moreInCell} aria-hidden>+{own.length + removed.length + (span ? 1 : 0) - 1}</span>}
          {!span && holdsRowRole && <button
            tabIndex={-1}
            disabled={busy}
            data-calendar-focus={`${roleId}:${personId}:${day}:add`}
            className={own.length || removed.length ? styles.cellPlus : styles.emptyCell}
            aria-label={`${t('newShift')}: ${person}, ${format(day)}`}
            title={`${t('newShift')}: ${person}, ${format(day)}`}
            aria-describedby={describesAvailability ? `availability-${key}` : undefined}
            onClick={() => live.current.select({ date: day, roleId, personId })}
            onContextMenu={cellMenu}
          >
            <Plus size={16} {...icon} />
          </button>}
        </div>
      </td>
    );
  }
  const selectedPeriod = selection ? periodFor(selection.date) : undefined;
  const selectedShifts = selection
    ? visible.filter(
        (s) =>
          s.date === selection.date &&
          s.isOpen &&
          (selection.personId
            ? people
                .find((p) => p.id === selection.personId)
                ?.roleIds.includes(s.roleId)
            : s.roleId === selection.roleId),
      )
    : [];
  const unavailableName = people.find((p) => p.id === unavailableFor?.personId)?.name ?? '';
  const selectedName = selection
    ? ((selection.personId
        ? people.find((p) => p.id === selection.personId)?.name
        : roles.find((r) => r.id === selection.roleId)?.name) ?? '')
    : '';
  function reviewDescription(
    s: { start: Date; end: Date; roleId: string; employeeId?: string | null },
    p: CalendarReview['periods'][number],
  ) {
    const formatter = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: p.timeZone,
    });
    return `${s.employeeId ? (p.labels.employees[s.employeeId] ?? t('unassigned')) : t('unassigned')} · ${p.labels.roles[s.roleId] ?? ''} · ${formatter.format(new Date(s.start))} – ${formatter.format(new Date(s.end))}`;
  }
  const visiblePeriods = data.periods.filter(p => p.locationId === venue && p.startDate <= to && p.endDate >= from
    && (p.status === 'idle' || p.status === 'draft' || p.status === 'published')
    && !data.periods.some(other => other.locationId === p.locationId && other.startDate === p.startDate && other.endDate === p.endDate
      && other.status !== 'superseded' && other.version > p.version));
  // Auto-fill offers dates, never schedule states (owner, 2026-10-29): each schedule
  // in view and each month in view that has none yet and has not ended.
  const monthEnd = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const fillChoices: { startDate: string; endDate: string; period?: PeriodSummary }[] = visiblePeriods.map(period => ({ startDate: period.startDate, endDate: period.endDate, period }));
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); month = addDays(monthEnd(month), 1).slice(0, 7)) {
    const startDate = `${month}-01`, endDate = monthEnd(month);
    if (endDate >= today && !data.periods.some(p => p.locationId === venue && p.startDate <= endDate && p.endDate >= startDate)) fillChoices.push({ startDate, endDate });
  }
  fillChoices.sort((a, c) => a.startDate.localeCompare(c.startDate));
  const fillDay = view === 'month' && visibleMonth && visibleMonth !== date.slice(0, 7) ? `${visibleMonth}-01` : date;
  const nextMonth = addDays(monthEnd(today.slice(0, 7)), 1).slice(0, 7);
  const nextChoice = { startDate: `${nextMonth}-01`, endDate: monthEnd(nextMonth) };
  const fillChoice = autoFillChoice === 'custom'
    ? (customStart && customEnd && customStart <= customEnd ? { startDate: customStart, endDate: customEnd } : undefined)
    : autoFillChoice === 'next' ? nextChoice
    : fillChoices.find(c => `${c.startDate}:${c.endDate}` === autoFillChoice)
      ?? fillChoices.find(c => c.startDate <= fillDay && c.endDate >= fillDay) ?? nextChoice;
  const clock = (instant: Date, timeZone: string) =>
    new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(instant));
  // Opening a dialog, menu or panel changes state the grid does not draw; reusing
  // the rendered rows lets React skip every cell instead of re-rendering the
  // whole period. Handlers read the latest render through `live`.
  const live = useRef({ select, edit, move, openReview, cancelOpening });
  useLayoutEffect(() => { live.current = { select, edit, move, openReview, cancelOpening }; });
  // Rule: every value the rows read, directly or through personCell, must derive from a dependency listed below.
  const gridRows = useMemo(() => <>
            <caption className="sr-only">
              {locations.find((l) => l.id === venue)?.name} · {heading}
            </caption>
            <thead>
              <tr>
                <th>
                  <div className={styles.filterWrap}>
                    <select
                      aria-label={t('roles')}
                      value={filter}
                      onChange={(e) => { live.current.cancelOpening(); setFilter(e.target.value); }}
                    >
                      <option value="all">{t(mobile ? 'allRolesShort' : 'allRoles')}</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    {mobile && <CaretDown className={styles.filterCaret} size={10} {...icon} />}
                  </div>
                  {!mobile && <CalendarPersonFilter query={personQuery} onlyMe={me ? onlyMe : undefined} matches={roster.filter(shown).length} />}
                </th>
                {days.map((d) => (
                  <th key={d} aria-label={[format(d, { dateStyle: 'full' }), holidayName(d)].filter(Boolean).join(', ')} data-day={d} data-today={d === today || undefined}>
                    <CalendarDayNotes key={`${venue}:${d}`} venue={venue} date={d} dateLabel={format(d, { day: 'numeric', month: 'short', year: 'numeric' })} hasNotes={data.noteDates?.includes(d) ?? false} disabled={busy} onBusy={setBusy} tabIndex={d === (days.includes(noteFocus) ? noteFocus : date) ? 0 : -1} onFocus={() => setNoteFocus(d)}>
                    <span data-month-start={(view === 'month' && d.endsWith('-01') && d !== days[0]) || undefined}>
                      <i className={styles.fullWeekday}>{view === 'month' && d.endsWith('-01') && d !== days[0] ? format(d, { month: 'short' }) : format(d, { weekday: view === 'week' ? 'long' : 'short' })}</i>
                      <i className={styles.compactWeekday}>{view === 'month' && d.endsWith('-01') && d !== days[0] ? format(d, { month: 'short' }) : format(d, { weekday: 'short' })}</i>
                    </span>
                    <strong aria-current={d === today ? 'date' : undefined}>
                      {view === 'week' ? compactWeekDate(d, locale) : Number(d.slice(-2))}
                    </strong>
                    {holidayName(d) && <small className={styles.holiday} title={holidayName(d)!}>{holidayName(d)}</small>}
                    </CalendarDayNotes>
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((g) => {
              const roleLabel = g.name || b('otherRoles');
              const openCount = scoped.filter((s) => s.isOpen && s.roleId === g.id).length;
              const surplus = (data.overstaffing ?? []).filter(w => w.roleId === g.id && days.includes(w.date));
              const surplusCount = surplus.reduce((total, w) => total + w.surplus, 0);
              return (
              <tbody key={g.id}>
                <tr ref={exitSurfaceRef} className={styles.roleRow}>
                  <th data-calendar-cell={`role:${g.id}`}>
                    <div className={styles.roleSummary} title={roleLabel}>
                    <CalendarRoleLabel name={roleLabel} focusKey={mobile ? `role:${g.id}` : undefined} />
                    <span className={styles.pill} data-role-open={openCount}>
                      <span className="sr-only">{t('roleOpen', { count: openCount })}</span>
                      <span className={styles.desktopOpen} aria-hidden>{openCount}</span>
                      <span className={styles.mobileOpen} aria-hidden>{openCount}</span>
                    </span>
                    {surplusCount > 0 && <span className={styles.pill} title={t('surplusLabel', { count: surplusCount })} data-role-surplus={surplusCount}>
                      <span aria-hidden>+{surplusCount}</span><span className="sr-only">{t('surplusLabel', { count: surplusCount })}</span>
                    </span>}
                    </div>
                  </th>
                  {days.map((d) => {
                    const count = visible.filter(
                      (s) => s.date === d && s.roleId === g.id && s.isOpen,
                    ).length;
                    const extra = surplus.find(w => w.date === d)?.surplus ?? 0;
                    const openingLabel = t(count ? 'openDay' : 'createOpeningDay', { role: roleLabel, date: format(d), count }) + (extra ? ` · +${extra} · ${t('surplusLabel', { count: extra })}` : '');
                    const changedOpening = data.changes.some(c => [c.before, c.after].some(s => s?.isOpen && s.date === d && s.roleId === g.id));
                    return (
                      <td key={d} data-calendar-cell={`${g.id}:open:${d}`} data-calendar-date={d} data-today={d === today || undefined}>
                        <button
                          data-calendar-focus={`${g.id}:open:${d}`}
                          data-opening-date={d}
                          data-opening-role={g.id}
                          data-calendar-opening-change={highlight && changedOpening || undefined}
                          data-review-located={locatedOpening?.date === d && locatedOpening.roleId === g.id ? 'true' : undefined}
                          tabIndex={-1}
                          disabled={busy || g.id === 'unassigned-role'}
                          aria-label={openingLabel}
                          title={openingLabel}
                          onClick={() => live.current.select({ date: d, roleId: g.id })}
                          className={highlight && changedOpening ? 'outline outline-2 -outline-offset-2 outline-accent' : count || extra ? undefined : styles.createOpening}
                        >
                          {count ? <span className={styles.pill}>{count}</span> : !extra && <Plus size={16} {...icon} />}
                          {extra > 0 && <span className={styles.pill} data-day-surplus={extra} title={t('surplusLabel', { count: extra })}>+{extra}</span>}
                        </button>
                      </td>
                    );
                  })}
                </tr>
                {g.people.filter(shown).map((p) => (
                  <tr ref={exitSurfaceRef} key={p.id}>
                    <th data-calendar-cell={`person:${g.id}:${p.id}`}>
                      <CalendarPerson employeeId={p.id} name={p.name} initials={initials.get(p.id) ?? ''} focusKey={`person:${g.id}:${p.id}`} />
                      <small title={t('hoursHelp')}>
                        {t('hours', { hours: hoursFormat.format(p.hours) })}
                      </small>
                    </th>
                    {days.map((d) => personCell(p.id, g.id, d))}
                  </tr>
                ))}
              </tbody>
              );
            })}
  </>,
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the roots every value drawn in the grid derives from
  [data, people, roles, locations, venue, view, date, today, locale, filter, mobile, canDrag, personQuery, onlyMe, me, busy, noteFocus, dragging, dropOver, clipboard, showChanges, locatedOpening, heading, t, b, payroll]);
  const keyboard = useCalendarKeyboard(table, busy, date, command, gridRows);
  const previousAction = addShiftButton.current;
  const actionWasFocused = !!previousAction && typeof document !== 'undefined' && document.activeElement === previousAction;
  const actionWasReturnTarget = !!previousAction && returnFocus.current === previousAction;
  const setActionRef = (button: HTMLButtonElement | null) => {
    addShiftButton.current = button;
    if (!button || button === previousAction) return;
    if (actionWasReturnTarget && returnFocus.current === previousAction) returnFocus.current = button;
    if (actionWasFocused && document.activeElement === document.body) button.focus();
  };
  const primaryAction = data.pending === 0 && roles.length > 0
    ? <button ref={setActionRef} data-schedule-viewport-action className={`${styles.primary} ${styles.addShift}`} disabled={busy} aria-label={t('addShiftPrimary')} title={t('addShiftPrimary')} onClick={() => roles.length === 1 ? addShift(roles[0].id) : setChooseAddRole(true)}><Plus size={20} {...icon} /></button>
    : data.pending > 0 ? <button ref={setActionRef} data-schedule-viewport-action className={`${styles.primary} ${styles.addShift}`} disabled={busy} onClick={() => openReview('publish')}><PaperPlaneTilt size={20} {...icon} />{t('publish')}</button> : null;
  return (
    <section className={styles.root}>
      <header className={styles.heading}>
        <h1 className={mobile ? 'sr-only' : undefined}>{t('title')}</h1>
        {locations.length === 1 ? <span className={styles.venueName} title={locations[0].name}>{locations[0].name}</span> : <label className={styles.venueName}>
          <span className="sr-only">{t('venue')}</span>
          <select
            value={venue}
            title={locations.find(location => location.id === venue)?.name}
            onChange={(e) => navigate(date, view, e.target.value)}
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>}
        {mobile && <CalendarTodayAction scroller={scroller} date={date} today={today} onToday={returnToToday} />}
      </header>
      {(data.pending > 0 || history.current.undo || history.current.redo) && (
        <section className={styles.pending} aria-label={t('pendingDates')}>
          <PencilSimple size={20} {...icon} />
          <div className={styles.pendingSummary}>
            <div className={styles.pendingTitle}>
              <strong className={styles.countBadge} title={data.changes.length ? t('pending', { count: data.changes.length }) : t('pendingDates')}><PencilSimple size={14} {...icon} /><span aria-hidden>{data.changes.length || t('pendingDates')}</span><span className="sr-only">{data.changes.length ? t('pending', { count: data.changes.length }) : t('pendingDates')}</span></strong>
              <CalendarDraftHelp label={t('draftHelp')}>{t('employeeBoundary')}</CalendarDraftHelp>
              {data.changes.length > 0 && (
                <button ref={changesToggle} className={styles.changesToggle} aria-pressed={highlight} onClick={() => setShowChanges(!highlight)}>
                  <Eye size={16} {...icon} />
                  <span>{t('showChanges')}</span>
                </button>
              )}
            </div>
            {outside.next && (
              <button className={styles.outsideJump} disabled={busy} onClick={showNextChange}>
                {t('outside', { count: outside.count })} · {t('nextChange', { date: format(outside.next.date) })}
              </button>
            )}
          </div>
          <div className={styles.actions}>
            {history.current.undo && <button disabled={busy} aria-label={historyText('undoAction', { action: historyLabel(history.current.undo, 'undo') })} title={historyText('undoAction', { action: historyLabel(history.current.undo, 'undo') })} onClick={() => void applyHistory('undo')}><ArrowCounterClockwise size={18} {...icon} /></button>}
            {history.current.redo && <button disabled={busy} aria-label={historyText('redoAction', { action: historyLabel(history.current.redo, 'redo') })} onClick={() => void applyHistory('redo')}>{historyText('redo')}</button>}
          </div>
        </section>
      )}
      <p role="status" className={styles.notice}>
        {(notice || sync.notice) && <span key={`${notice}:${sync.notice}`} ref={statusExitRef} className={styles.statusText}>
          {autoFillResult ? <><span className="sr-only">{notice}</span><span className={styles.resultBadges} data-auto-fill-result aria-hidden>
            <span>{autoFill('resultScope', { from: autoFillResult.from, to: autoFillResult.to })}</span>
            <span className={styles.countBadge}>{t('assigned', { count: autoFillResult.assigned })}</span>
            <span className={`${styles.countBadge} ${styles.open}`}>{t('open', { count: autoFillResult.unfilled })}</span>
          </span></> : notice}{notice && sync.notice ? ' ' : null}{sync.notice}
        </span>}
      </p>
      {error && !selection && !review && !removing && !clearing && !restoreBreaks && <CalendarError message={error} scroller={scroller} dismiss={setError} />}
      {openingFailed && !review && <button ref={openingRetry} className={styles.openingRetry} disabled={busy} onClick={() => openReview(action)}>{opening('review')}</button>}
      <div className={styles.toolbar}>
        {mobile && actionHost ? createPortal(primaryAction, actionHost) : primaryAction}
        {mobile && <CalendarDatePicker mobile date={pickerDate} view={view} heading={heading} today={today} onOpen={cancelOpening} onNavigate={navigate} />}
        {!mobile && <div className={styles.dateControls}>
          <button className={styles.periodArrow} aria-label={t('previous')} title={t('previous')} onClick={() => step(-1)}>
            <ArrowLeft size={18} {...icon} />
          </button>
          <button className={styles.periodArrow} aria-label={t('next')} title={t('next')} onClick={() => step(1)}>
            <ArrowRight size={18} {...icon} />
          </button>
          <CalendarDatePicker mobile={false} date={pickerDate} view={view} heading={heading} today={today} onOpen={cancelOpening} onNavigate={navigate} />
        </div>}
        <p className={styles.staffing}>
          <span className={styles.countBadge} aria-label={t('assigned', { count: scoped.filter(s => !s.isOpen).length })} title={t('assigned', { count: scoped.filter(s => !s.isOpen).length })}>{t('assigned', { count: scoped.filter(s => !s.isOpen).length })}</span>
          <span className={`${styles.countBadge} ${styles.open}`} aria-label={t('open', { count: scoped.filter(s => s.isOpen).length })} title={t('open', { count: scoped.filter(s => s.isOpen).length })}>{t('open', { count: scoped.filter(s => s.isOpen).length })}</span>
        </p>
        <div className={styles.toggle}>
          {(['month', 'week'] as const).map((v) => (
            <button
              key={v}
              aria-pressed={v === view}
              onClick={() => navigate(date, v)}
            >
              {t(v)}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.gridFrame} data-calendar-frame>
      <div ref={scroller} className={styles.scroller}>
        <table ref={table} style={{ '--calendar-days-width': `${days.length * 56}px` } as CSSProperties} role="grid" aria-label={b('gridLabel')} aria-keyshortcuts="Shift+F10 Control+Enter F2 Control+C Control+X Control+V Delete" aria-describedby={mobile ? undefined : "calendar-keyboard-help"} onPointerDownCapture={keyboard.onPointerDownCapture} onClickCapture={keyboard.onClickCapture} onFocusCapture={keyboard.onFocusCapture} onBlurCapture={keyboard.onBlurCapture} onKeyDown={keyboard.onKeyDown} className={view === 'week' ? styles.week : ''} data-show-changes={highlight || undefined}>
          {gridRows}
        </table>
      </div>
      </div>
      <footer className={styles.calendarFooter}>
      <details className={styles.moreActions} onToggle={event => {
        if (event.target !== event.currentTarget) return;
        const open = event.currentTarget.open;
        if (!open) moreExit.current(); else clearExitShells();
        setMoreOpen(open);
      }}><summary aria-label={t('moreActions')} title={t('moreActions')} onClick={event => { if (event.currentTarget.parentElement?.hasAttribute('open')) moreExit.current = captureExitShell(morePanel.current) ?? (() => {}); }}><DotsThree size={24} {...icon} /></summary>
      <div ref={morePanel} className={styles.moreActionsPanel}>{moreOpen && <AnimatedDetails className={styles.keyboardDisclosure} label={<><Keyboard size={18} {...icon} />{t('keyboardShortcuts')}</>} captureChild><CalendarKeyboardHelp mode={keyboard.mode} /></AnimatedDetails>}
      <div className={styles.footerActions}>{moreOpen && <>{data.pending > 0 && <button type="button" className={`${secondaryButtonClass} ${styles.dangerAction}`} disabled={busy} onClick={() => openReview('discard')}><FileX size={18} {...icon} />{t('discard')}</button>}<Link href={`/owner/locations/${encodeURIComponent(venue)}/staffing`} className={styles.staffingLink}><UsersThree size={18} {...icon} />{t('staffingNeeds')}</Link><button type="button" className={`${secondaryButtonClass} ${styles.dangerAction}`} onClick={openClear}><Trash size={18} {...icon} />{t('clear')}</button>{canOrderRoles && <CalendarRoleOrder roles={roles} />}<span><button ref={autoFillButton} type="button" className={buttonClass} onClick={() => { setAutoFillError(''); setAutoFillChoice(null); setAutoFillOpen(true); }}><MagicWand size={18} {...icon} />{autoFill('title')}</button></span></>}{managementActions}
      {moreOpen && data.periods.some(p => p.startDate <= to && p.endDate >= from) && (
        <nav className={styles.advanced} aria-label={t('complianceReport')}>
          {data.periods.filter(p => p.startDate <= to && p.endDate >= from).length === 1 ? (
            <Link href={`/owner/periods/${data.periods.find(p => p.startDate <= to && p.endDate >= from)!.id}/compliance`}><ClipboardText size={18} {...icon} />{t('complianceReport')}</Link>
          ) : <AnimatedDetails label={<><ClipboardText size={18} {...icon} />{t('complianceReport')}</>}>
            {data.periods.filter(p => p.startDate <= to && p.endDate >= from).map(p => <Link key={p.id} href={`/owner/periods/${p.id}/compliance`}>{periodLabel(p)}</Link>)}
          </AnimatedDetails>}
        </nav>
      )}
      </div></div>
      </details>
      </footer>
      {chooseAddRole && <Dialog title={t('chooseShiftRole')} compact onClose={() => {
        setChooseAddRole(false);
        requestAnimationFrame(() => {
          const button = addShiftButton.current;
          const overlay = document.querySelector('dialog[open], [aria-modal="true"]') || (CSS.supports('selector(:popover-open)') && document.querySelector(':popover-open'));
          if (document.activeElement === document.body && !overlay && button?.isConnected && !button.disabled) button.focus();
        });
      }}>
        <div className={styles.body}>{roles.map(role => <button key={role.id} className={styles.secondaryAction} onClick={() => addShift(role.id)}>{role.name}</button>)}</div>
      </Dialog>}
      {autoFillOpen && <Dialog title={autoFill('title')} compact busy={autoFillBusy} onClose={closeAutoFill}>
        <div className={styles.body}>
          <p>{autoFill('description')}</p>
          <fieldset className={styles.fillChoices} disabled={autoFillBusy}>
            <legend>{autoFill('dates')}</legend>
            <label><input type="radio" name="auto-fill-dates" checked={autoFillChoice === 'next' || (!autoFillChoice && fillChoice?.startDate === nextChoice.startDate && fillChoice?.endDate === nextChoice.endDate)} onChange={() => setAutoFillChoice('next')} />{autoFill('nextMonth', { month: format(nextChoice.startDate, { month: 'long', year: 'numeric' }) })}</label>
            {fillChoices.filter(c => c.startDate !== nextChoice.startDate || c.endDate !== nextChoice.endDate).map(c => {
              const key = `${c.startDate}:${c.endDate}`;
              return <label key={key}>
                <input type="radio" name="auto-fill-dates" value={key} checked={autoFillChoice !== 'custom' && autoFillChoice !== 'next' && c === fillChoice} onChange={() => { setAutoFillChoice(key); setAutoFillError(''); }} />
                {c.startDate.endsWith('-01') && c.endDate === monthEnd(c.startDate.slice(0, 7)) ? format(c.startDate, { month: 'long', year: 'numeric' }) : periodLabel(c)}
              </label>;
            })}
            <label><input type="radio" name="auto-fill-dates" checked={autoFillChoice === 'custom'} onChange={() => setAutoFillChoice('custom')} />{autoFill('custom')}</label>
          </fieldset>
          {autoFillChoice === 'custom' && <div className={styles.fillCustom}><label>{autoFill('startDate')}<input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)} /></label><label>{autoFill('endDate')}<input type="date" value={customEnd} min={customStart || undefined} onChange={e => setCustomEnd(e.target.value)} /></label></div>}
          {autoFillError && <div role="alert" className={styles.error}>{autoFillError}</div>}
        </div>
        <footer>
          <button disabled={autoFillBusy} onClick={closeAutoFill}>{t('cancel')}</button>
          <button data-primary-action className={styles.primary} disabled={autoFillBusy || !fillChoice} aria-busy={autoFillBusy} onClick={() => { if (fillChoice) void runAutoFill(fillChoice); }}>
            {autoFill(autoFillFeedback ? 'filling' : 'fill')}
          </button>
        </footer>
      </Dialog>}
      {menu && !busy && canDrag && <CalendarContextMenu className={styles.contextMenu}
        anchor={menu.anchor} trigger={menu.trigger} keyboard={menu.keyboard} commands={commandsFor(menu.target)}
        onClose={selected => { setMenu(null); if (!selected) menu.trigger.focus({ preventScroll: true }); }}
      />}
      {removedMenu && !busy && <CalendarContextMenu className={styles.contextMenu}
        anchor={removedMenu.anchor} trigger={removedMenu.trigger} keyboard={removedMenu.keyboard}
        commands={[
          { id: 'restore', label: restoring('restore'), run: () => { removedMenu.trigger.focus({ preventScroll: true }); void restoreShift(removedMenu.shift, false); } },
          { id: 'assign', label: restoring('assignElse'), run: () => { removedMenu.trigger.focus({ preventScroll: true }); void restoreShift(removedMenu.shift, true); } },
        ]}
        onClose={selected => { setRemovedMenu(null); if (!selected) removedMenu.trigger.focus({ preventScroll: true }); }}
      />}
      {timeOff && <Dialog title={b(timeOff.kind)} compact busy={busy} onClose={() => { setTimeOff(null); restoreSoon(); }}>
        <div className={styles.body}>
          <p>{timeOff.person}</p>
          <p className={styles.dialogDate}>{format(timeOff.date, { dateStyle: 'full' })}</p>
          <p>{t('timeOffHelp')}</p>
          <button className={styles.secondaryAction} onClick={() => { const target = timeOff, focus = returnFocus.current, cell = returnCell.current; setTimeOff(null); select(target); returnFocus.current = focus; returnCell.current = cell; }}>{t('reviewAssignment')}</button>
          {timeOff.personId && availabilityAction(timeOff.personId, timeOff.date)}
        </div>
      </Dialog>}
      {selection && (
        <Dialog
          title={<>{selection.personId || demandChoice ? t('assignShift') : selectedName}<span className={selection.personId || demandChoice ? styles.assignmentPerson : styles.dialogDate}>{(selection.personId || demandChoice) && selectedName}{' · '}<span className={styles.dialogDate}>{format(selection.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span></>}
          compact
          busy={busy}
          onClose={closeSelection}
        >
          <div className={styles.body}>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            {selectedPeriod?.status === 'generating' ? (
              <p>{t('busyDay')}</p>
            ) : (
              <>
                {selection.personId || demandChoice ? <CalendarAssignment
                  key={`${selection.personId ?? selection.roleId}:${selection.date}`}
                  venue={venue} date={selection.date} employeeId={selection.personId}
                  shifts={demandChoice ? selectedShifts.filter(shift => shift.roleId === demandChoice.roleId && shift.startsAt === demandChoice.startsAt && shift.endsAt === demandChoice.endsAt) : selectedShifts} peers={selectedPeriod?.shifts ?? []} people={people} roles={roles} roleId={selection.roleId}
                  windows={windowsForDate(data.windows ?? [], selection.date, data.needs)}
                  onBusy={setBusy}
                  onAssigned={(name, warnings, result) => {
                    recordHistory(result, historyText('assignment', { name, time: '' }));
                    returnFocus.current = null;
                    setNotice(warnings.length
                      ? `${grid('editAssignedBroke', { name, count: warnings.length })} ${warnings.map((w) => grid(`reason_${reasonOf[w]}`)).join(', ')}`
                      : quick('assigned', { name }));
                    restoreAfterRefresh(); closeSelection(); router.refresh();
                  }}
                  onDetails={(shift, read, personId) => {
                    setSelection(null);
                    setPrepared({ read: { ...read, shiftId: shift.id }, selection: { ...selection, personId } });
                  }}
                /> : selectedShifts.length === 0 ? null : (
                  <ul className={styles.positions}>{openingChoices(selectedShifts).map(({ shift: s, count }, index) => {
                    const key = `${s.roleId}:${s.startsAt}:${s.endsAt}`, time = `${s.startTime}–${s.endTime}${s.endsNextDay ? ' +1' : ''}`;
                    // Edits affect added openings; removal also handles one real staffing opening.
                    const slot = visible.filter(p => !p.staffingDemand && p.roleId === s.roleId && p.startsAt === s.startsAt && p.endsAt === s.endsAt);
                    const added = addedOpenings(slot.filter(p => p.isOpen).length, slot.length, staffingNeed(data.windows ?? [], today, s, data.needs));
                    const editable = slot.filter(p => p.isOpen).sort((a, b) => Number(b.isManualOverride) - Number(a.isManualOverride)
                      || (a.lineageId ?? a.id).localeCompare(b.lineageId ?? b.id) || a.id.localeCompare(b.id)).slice(0, added);
                    const breaks = [...new Set(editable.map(p => p.breakMinutes ?? 0))].sort((a, b) => a - b);
                    const mixedBreaks = breaks.length > 1;
                    const erasedOpening = slot.find(p => p.needsReassigning);
                    const needsReassignment = Boolean(erasedOpening);
                    const canPrepareErased = Boolean(erasedOpening && periodFor(s.date)?.status === 'published' && erasedOpening.startsAt > Date.now());
                    const removeCount = needsReassignment ? 0 : added || (slot.some(p => p.isOpen) ? 1 : 0);
                    const staffing = count > added && <p>{t('staffingStays', { count: count - added })}</p>;
                    return (
                    <li key={s.id}>{openingAction?.key === key && openingAction.kind === 'edit' ? (
                      <form
                        aria-label={t('editOpeningsTitle')}
                        className={`${styles.addForm} ${styles.firstOpening} ${styles.openingForm}`}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const fields = new FormData(e.currentTarget);
                          const value = { start: String(fields.get('start')), end: String(fields.get('end')), breakMinutes: Number(fields.get('breakMinutes')), count: Number(fields.get('count')) };
                          if (value.start === value.end) { setError(t('openingsInvalid')); return; }
                          if (value.start === s.startTime && value.end === s.endTime && value.breakMinutes === (editable[0]?.breakMinutes ?? 0) && value.count === added && !mixedBreaks) { closeOpeningAction(key, 'edit'); return; }
                          void changeOpenings(s, count, added, value);
                        }}
                      >
                        <h3>{t('editOpeningsTitle')}</h3>
                        <div className={styles.pair}>
                          <label>{t('start')}<TimeInput required autoFocus name="start" defaultValue={s.startTime} /></label>
                          <label>{t('end')}<TimeInput required name="end" defaultValue={s.endTime} /></label>
                        </div>
                        <div className={styles.pair}>
                          <label>{t('breakMinutes')}<input required name="breakMinutes" type="number" inputMode="numeric" min="0" max="240" step="5" defaultValue={editable[0]?.breakMinutes ?? 0} /></label>
                          <label>{t('quantity')}<input required name="count" type="number" min="1" max="50" defaultValue={added} /></label>
                        </div>
                        <p>{t('overnight')}</p>
                        {mixedBreaks && <label className={styles.mixedBreakAck}>
                          <input type="checkbox" required />
                          <span>{t('mixedBreaks', { breaks: breaks.join(', ') })}</span>
                        </label>}
                        {staffing}
                        <div className={styles.actions}>
                          <button type="button" disabled={busy} onClick={() => closeOpeningAction(key, 'edit')}>{t('cancel')}</button>
                          <button type="submit" className={styles.primary} disabled={busy}>{t(busyFeedback ? 'saving' : 'saveOpenings')}</button>
                        </div>
                      </form>
                    ) : openingAction?.key === key ? (
                      <div className={styles.openingForm}>
                        <p><strong>{t('removeOpeningsQuestion', { count: removeCount, time })}</strong></p>
                        {added ? staffing : <p>{t('removeStaffingNote')}</p>}
                        <div className={styles.actions}>
                          <button type="button" autoFocus disabled={busy} onClick={() => closeOpeningAction(key, 'remove')}>{t('cancel')}</button>
                          <button type="button" className={styles.primary} disabled={busy}
                            onClick={() => void changeOpenings(s, count, added, { start: s.startTime, end: s.endTime, breakMinutes: s.breakMinutes ?? 0, count: 0 })}>
                            {busyFeedback ? t('saving') : t('removeOpeningsConfirm', { count: removeCount })}
                          </button>
                        </div>
                      </div>
                    ) : <>
                      <div><strong>{time}</strong><small>{t('open', { count })}</small>{count > added && <small className={styles.staffingPart}>{t('fromStaffing', { count: count - added })}</small>}{needsReassignment && <small>{t(canPrepareErased ? 'prepareErasedHelp' : 'retainedAssignmentHelp')}</small>}</div>
                      <div className={styles.openingActions}>
                        <button data-primary-action autoFocus={index === 0} className={styles.primary} disabled={busy} onClick={() => erasedOpening ? edit(erasedOpening, selection) : s.staffingDemand ? setDemandChoice(s) : edit(s, selection)}>{t('assign')}</button>
                        {canPrepareErased && <button disabled={busy} onClick={() => void run(async () => {
                          await api('/api/owner/calendar/edit', { venue, date: s.date });
                          focusAdd.current = data;
                          router.refresh();
                        })}>{t('prepareErased')}</button>}
                        {added > 0 && !needsReassignment && <button disabled={busy} data-opening-action={`edit:${key}`} aria-label={t('editOpeningsLabel', { time })} onClick={() => { setAdding(false); setError(''); setOpeningAction({ key, kind: 'edit' }); }}>{t('editOpenings')}</button>}
                        {removeCount > 0 && <button disabled={busy} data-opening-action={`remove:${key}`} aria-label={t('removeOpeningsLabel', { time })} onClick={() => { setAdding(false); setError(''); setOpeningAction({ key, kind: 'remove' }); }}>{t('removeOpenings')}</button>}
                      </div>
                    </>}
                    </li>
                    );
                  })}</ul>
                )}
                {!selection.personId && !demandChoice && data.needs && <DayNeedEditor
                  key={`${selection.roleId}:${selection.date}`} venue={venue} date={selection.date} roleId={selection.roleId}
                  roleName={selectedName} today={today} needs={data.needs} onBusy={setBusy}
                  onSaved={result => recordHistory(result, historyText('edit', { name: selectedName, time: '' }))} />}
                {!selection.personId && !demandChoice && selectedShifts.some(shift => shift.staffingDemand) && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('demandHelp')} <Link href={`/owner/locations/${encodeURIComponent(venue)}/staffing`} className="underline underline-offset-4">{t('staffingNeeds')}</Link></p>}
                {!selection.personId && !demandChoice && (adding ? (

                  <form
                    aria-label={t('createShift')}
                    className={`${styles.addForm} ${selectedShifts.length === 0 ? styles.firstOpening : ''}`}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fields = new FormData(e.currentTarget);
                      const value = {
                        date: selection.date,
                        roleId: selection.roleId,
                        start: String(fields.get('start')),
                        end: String(fields.get('end')),
                        count: Number(fields.get('count')),
                      };
                      void run(async () => {
                        if (value.start === value.end)
                          throw new Error('invalid_request');
                        const ready: Prepared = await api(
                          '/api/owner/calendar/edit',
                          { venue, date: selection.date },
                        );
                        const result = await api('/api/owner/calendar/positions', {
                          ...value,
                          periodId: ready.period.id,
                        });
                        recordHistory(result, historyText('opening', { time: `${value.start}–${value.end}` }));
                        setAdding(false);
                        setNotice(grid('newCreated'));
                        router.refresh();
                      });
                    }}
                  >
                    <h3>{t('createShift')}</h3>
                    <div className={styles.pair}>
                      <label>
                        {t('start')}
                        <TimeInput
                          required

                          name="start"
                          defaultValue={newShiftHours(windowsForDate(data.windows ?? [], selection.date, data.needs), selection.date, selection.roleId).start}
                        />
                      </label>
                      <label>
                        {t('end')}
                        <TimeInput
                          required

                          name="end"
                          defaultValue={newShiftHours(windowsForDate(data.windows ?? [], selection.date, data.needs), selection.date, selection.roleId).end}
                        />
                      </label>
                    </div>
                    <label>
                      {t('quantity')}
                      <input
                        required
                        name="count"
                        type="number"
                        min="1"
                        max="50"
                        defaultValue="1"
                      />
                    </label>
                    <p>{t('overnight')}</p>
                    <div className={styles.actions}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setAdding(false)}
                      >
                        {t('cancel')}
                      </button>
                      <button
                        type="submit"
                        data-primary-action autoFocus
                        className={styles.primary}
                        disabled={busy}
                      >
                        {t(busyFeedback ? 'saving' : 'add')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <button ref={addPosition} className={styles.secondaryAction} disabled={busy} onClick={() => { setOpeningAction(null); setAdding(true); }}>
                    <Plus size={16} {...icon} />
                    {t('addPosition')}
                  </button>
                ))}
              </>
            )}
            {selection.personId && availabilityAction(selection.personId, selection.date)}
          </div>
        </Dialog>
      )}
      {unavailableFor && (
        <Dialog
          title={<>{unavailability(unavailableFor.available ? 'markAvailable' : 'markUnavailable')}<span className={styles.assignmentPerson}>{unavailableName}{' · '}<span className={styles.dialogDate}>{format(unavailableFor.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span></>}
          compact
          busy={busy}
          onClose={closeUnavailable}
        >
          <CalendarUnavailability
            employeeId={unavailableFor.personId} name={unavailableName} date={unavailableFor.date} available={unavailableFor.available}
            shifts={fullShifts.filter((s) => s.employeeId === unavailableFor.personId)}
            onBusy={setBusy}
            onCancel={closeUnavailable}
            onSaved={(text) => {
              setNotice(text);
              restoreAfterRefresh(); closeUnavailable();
            }}
            onOpenShift={(shift) => {
              // The dialog's own button is focused now; the shift panel returns to the cell.
              const focus = returnFocus.current, cell = returnCell.current;
              setUnavailableFor(null);
              void edit(shift, { date: shift.date, roleId: shift.roleId, personId: unavailableFor.personId });
              returnFocus.current = focus; returnCell.current = cell;
            }}
          />
        </Dialog>
      )}
      {prepared && (
        <ShiftPanel
          beforeWrite={prepared.read.period.status === 'published' ? async shift => {
            const next: Prepared = await api('/api/owner/calendar/edit', { venue, date: shift.date, shiftId: shift.id });
            if (!next.shiftId) throw new Error('review_stale');
            return { periodId: next.period.id, shiftId: next.shiftId };
          } : undefined}
          edit={{
            periodId: prepared.read.period.id,
            locationId: venue,
            employees: people,
            roles,
            timeZone: prepared.read.grid.timeZone,
            minDailyRestHours: prepared.read.grid.minDailyRestHours,
            windows: windowsForDate(data.windows ?? [], prepared.selection.date, data.needs),
          }}
          shifts={prepared.read.grid.weeks.flatMap((w) =>
            w.days.flatMap((d) => d.shifts),
          )}
          status={prepared.read.period.status}
          onDismiss={closeEditor}
          onHistory={(result, name, time) => recordHistory(result, historyText('edit', { name, time }))}
        >
          <LaunchEditor
            shift={prepared.read.grid.weeks
              .flatMap((w) => w.days.flatMap((d) => d.shifts))
              .find((s) => s.id === prepared.read.shiftId)}
            {...prepared.selection}
            hours={newShiftHours(windowsForDate(data.windows ?? [], prepared.selection.date, data.needs), prepared.selection.date, prepared.selection.roleId)}
          />
        </ShiftPanel>
      )}
      {historyConfirm && (
        <Dialog title={historyText('confirmTitle')} busy={false} onClose={() => { historyConfirm.resolve(false); setHistoryConfirm(null); }} compact>
          <div className={styles.body}>
            <p>{historyText('confirm', { rules: historyConfirm.rules })}</p>
            <div className={styles.actions}>
              <button className={styles.primary} onClick={() => { historyConfirm.resolve(true); setHistoryConfirm(null); }}>{historyText('confirmApply')}</button>
              <button onClick={() => { historyConfirm.resolve(false); setHistoryConfirm(null); }}>{historyText('cancel')}</button>
            </div>
          </div>
        </Dialog>
      )}
      {removing && (
        <Dialog title={grid('deleteShift')} busy={busy} onClose={closeRemove} compact>
          <div className={styles.body}>
            <p><strong>{removing.employeeName ?? t('unassigned')}, {format(removing.date)}, {hoursOf(removing)}</strong></p>
            <p>{removing.employeeName ? grid('deleteQuestionAssigned', { name: removing.employeeName }) : grid('deleteQuestion')}</p>
            {error && <p role="alert" className={styles.error}>{error}</p>}
          </div>
          <footer>
            <button disabled={busy} onClick={closeRemove}>{grid('deleteCancel')}</button>
            <button data-primary-action className={styles.primary} disabled={busy} onClick={applyRemove}>
              {busyFeedback ? t('saving') : grid('deleteConfirm')}
            </button>
          </footer>
        </Dialog>
      )}
      {restoreBreaks && (
        <Dialog title={restoring('title')} busy={busy} onClose={closeRestore} compact>
          <div className={styles.body}>
            <p><strong>{restoreBreaks.shift.employeeName}, {format(restoreBreaks.shift.date)}, {hoursOf(restoreBreaks.shift)}</strong></p>
            <p>{restoring('breaks', { name: restoreBreaks.shift.employeeName ?? '', count: restoreBreaks.warnings.length })}</p>
            {error && <p role="alert" className={styles.error}>{error}</p>}
          </div>
          <footer>
            <button disabled={busy} onClick={closeRestore}>{t('cancel')}</button>
            <button data-primary-action className={styles.primary} disabled={busy} onClick={() => restoreShift(restoreBreaks.shift, false, restoreBreaks.warnings)}>
              {busyFeedback ? t('saving') : restoring('anyway', { rules: restoreBreaks.warnings.map((w) => grid(`reason_${reasonOf[w]}`)).join(', ') })}
            </button>
          </footer>
        </Dialog>
      )}
      {clearing && (
        <Dialog title={t('clearTitle')} busy={busy} onClose={closeClear} compact>
          <div className={styles.body}>
            <strong>{locations.find((l) => l.id === venue)?.name}</strong>
            <p>{t('scope')}</p>
            <p>
              {t('clearShifts', { count: clearing.shifts })}
              {clearing.people.length > 0 && <>{' '}{t('clearPeople', {
                people: new Intl.ListFormat(locale, { type: 'conjunction' }).format(clearing.people),
                peopleCount: clearing.people.length,
                count: clearing.assigned,
              })}</>}
            </p>
            <p>{t('clearHelp')}</p>
            {error && <p role="alert" className={styles.error}>{error}</p>}
          </div>
          <footer>
            <button disabled={busy} onClick={closeClear}>{t('cancel')}</button>
            <button data-primary-action className={styles.primary} disabled={busy} onClick={applyClear}>
              {t(busyFeedback ? 'saving' : 'clearConfirm', { count: clearing.shifts })}
            </button>
          </footer>
        </Dialog>
      )}
      {review && (
        <Dialog
          title={t(action === 'publish' ? 'reviewTitle' : 'discardTitle')}
          busy={busy}
          onClose={closeReview}
        >
          <div className={styles.body}>
            <strong>{locations.find((l) => l.id === venue)?.name}</strong>
            <p>{t(action === 'publish' ? 'publishScopeAt' : 'discardScopeAt', { venue: locations.find((l) => l.id === venue)?.name ?? '' })}</p>
            {action === 'discard' && <p>{t('discardHelp')}</p>}
            {data.changes.length > 0 && (
              <button className={styles.viewInCalendar} disabled={busy} onClick={viewInCalendar}>
                <Eye size={16} {...icon} />
                {t('viewInCalendar')}
              </button>
            )}
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            {reviewNotice && (
              <p ref={reviewSummary} role="status" tabIndex={-1}>{reviewNotice}</p>
            )}
            {reviewStale && (
              <button ref={refreshReviewButton} disabled={busy} onClick={refreshReview}>
                {recovery(refreshingReview ? 'refreshing' : 'refresh')}
              </button>
            )}
            {reviewPeriods.length === 0 && <p>{t('reviewNoChanges')}</p>}
            {reviewPeriods.map((p) => (
              <section key={p.periodId} data-review-period={p.startDate} className={styles.reviewPeriod}>
                <h3>{periodLabel(p)}</h3>
                {Object.entries(reviewDays(p)).map(([kind, days]) => days.length > 0 && (
                  <section key={kind} data-review-section={kind}>
                    <h4>{t(kind === 'changes' ? 'reviewChanges' : 'reviewStillOpen')}</h4>
                {days.map((d) => (
                  <section key={d.date} className={styles.reviewDay}>
                    <h5>{format(d.date, { weekday: 'short', day: 'numeric', month: 'short' })}</h5>
                    <ul>
                      {d.lines.map((line) => {
                        const s = line.shift;
                        const person = (id: string | null) => (id && p.labels.employees[id]) || t('unassigned');
                        // The break is part of what changed (ADR 0059), so a line names it.
                        const hours = (shift: { start: Date; end: Date; breakMinutes?: number }, nextDay: boolean) =>
                          `${clock(shift.start, p.timeZone)}–${clock(shift.end, p.timeZone)}${nextDay ? ' +1' : ''}${shift.breakMinutes ? ` · ${t('reviewBreak', { minutes: shift.breakMinutes })}` : ''}`;
                        const dateOf = (instant: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: p.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
                        const priorHours = line.kind === 'retimed' && dateOf(line.before.start) !== dateOf(line.shift.start)
                          ? `${format(dateOf(line.before.start), { day: 'numeric', month: 'short' })} ${hours(line.before, line.beforeNextDay)}`
                          : line.kind === 'retimed' ? hours(line.before, line.beforeNextDay) : '';
                        // An unassign reads as who lost the shift, not as a new opening (GCAL QA P2).
                        const tag = line.kind === 'open'
                          ? (line.shift.previousEmployeeId ? 'takenOff' : p.opened?.includes(s.shiftId) ? 'added' : 'openTag')
                          : line.kind === 'retimed' ? 'changed' : line.kind;
                        const openingShift = (line.kind === 'open' || line.kind === 'retimed') && 'reasons' in line.shift
                          ? line.shift as CalendarReview['periods'][number]['diff']['unfilled'][number] : null;
                        const who = line.kind === 'changed'
                          ? t('changeTo', { before: person(line.shift.previousEmployeeId), after: person(line.shift.employeeId) })
                          : line.kind === 'open'
                            ? (line.shift.previousEmployeeId ? person(line.shift.previousEmployeeId) : tag === 'added' ? t('unassigned') : null)
                            : 'employeeId' in line.shift ? person(line.shift.employeeId) : t('unassigned');
                        return (
                          <li key={s.shiftId}>
                            <strong className={styles.reviewTag} data-tag={tag}>{t(tag)}</strong>{' '}
                            <span className={styles.reviewTime}>
                              {line.kind === 'retimed' ? t('changeTo', { before: priorHours, after: hours(s, line.nextDay) }) : hours(s, line.nextDay)}
                            </span>{' '}
                            <span className={styles.reviewWho}>{who && <>{who} · </>}{p.labels.roles[s.roleId] ?? ''}</span>
                            {openingShift && (
                              <button data-review-opening={s.shiftId} aria-label={`${opening('show')}: ${reviewDescription(openingShift, p)}`} disabled={busy || reviewStale} onClick={() => showOpening(p, openingShift)}>{opening('show')}</button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
                  </section>
                ))}
                {p.openBefore > 0 && <p className={styles.open}>
                  <span>{t('reviewOpenBefore', { count: p.openBefore })}</span>{' '}
                  <button disabled={busy || reviewStale} onClick={() => {
                    const existing = p.diff.unfilled.find(shift => !p.opened?.includes(shift.shiftId));
                    if (existing) void showOpening(p, existing);
                  }}>{t('viewInCalendar')}</button>
                </p>}
                {p.diff.noted.length > 0 && <p>{t('reviewNotes', { count: p.diff.noted.length })}</p>}
                {p.overrides === null ? (
                  <p className={styles.error}>{t('rulesUnavailable')}</p>
                ) : (
                  p.overrides.length > 0 && (
                    <section className={styles.warning}>
                      <h4>{t('warnings')}</h4>
                      <ul>
                        {p.overrides.map((w) => (
                          <li key={w.shiftId}>
                            {p.labels.employees[w.employeeId]} ·{' '}
                            {new Intl.DateTimeFormat(locale, {
                              dateStyle: 'medium',
                              timeZone: p.timeZone,
                            }).format(new Date(w.start))}
                            :{' '}
                            <CalendarReviewWarnings rules={w.rules} />
                          </li>
                        ))}
                      </ul>
                    </section>
                  )
                )}
              </section>
            ))}
            {action === 'publish' && !!review.overstaffing?.length && <section className={styles.warning} data-overstaffing-review>
              <h3>{t('surplusTitle')}</h3>
              <ul>{review.overstaffing.map(w => <li key={`${w.date}:${w.roleId}`}>
                {t('surplusWarning', { date: format(w.date, { weekday: 'short', day: 'numeric', month: 'short' }), role: w.roleName, count: w.surplus, positions: w.positions, needed: w.needed })}
              </li>)}</ul>
            </section>}
            {(review.untold.noLogin > 0 || review.untold.unlinked > 0) && (
              <p>{t('untold', { count: review.untold.noLogin, unlinked: review.untold.unlinked })}</p>
            )}
            {action === 'publish' &&
              review.acknowledgementRequired && (
                <label className={styles.ack}>
                  <input
                    type="checkbox"
                    checked={ack}
                    disabled={busy || reviewStale}
                    onChange={(e) => setAck(e.target.checked)}
                  />
                  {t(!review.overstaffing?.length && !review.periods.some(p => p.overrides?.length) ? 'ackExisting' : 'ack')}
                </label>
              )}
          </div>
          <footer>
            <button disabled={busy} onClick={closeReview}>
              {t('cancel')}
            </button>
            <button
              className={styles.primary}
              disabled={
                busy ||
                reviewStale ||
                !review.periods.length ||
                (action === 'publish' && !!review.acknowledgementRequired && !ack) ||
                (action === 'publish' &&
                  review.periods.some(
                    (p) =>
                      p.overrides === null || (p.overrides.length > 0 && !ack),
                  ))
              }
              onClick={applyReview}
            >
              {t(busyFeedback && !refreshingReview ? 'saving' : action)}
            </button>
          </footer>
        </Dialog>
      )}
    </section>
  );
}
