'use client';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';

import { useTranslations } from 'next-intl';
import { chooseClick, type Press } from './calendar-pointer';
import styles from './calendar-workspace.module.css';

function createMode() {
  let value = false;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (next: boolean) => { if (next !== value) { value = next; for (const listener of listeners) listener(); } },
  };
}

export function CalendarKeyboardHelp({ mode }: { mode: ReturnType<typeof createMode> }) {
  const actions = useSyncExternalStore(mode.subscribe, mode.get, () => false);
  const t = useTranslations('CalendarKeyboard');
  const shortcuts = actions
    ? [['Tab / ↑ ↓ ← →', 'choose'], [`Enter / ${t('space')}`, 'open'], ['Esc / F2', 'navigate']] as const
    : [[t('tap'), 'select'], [t('click'), 'open'], ['Ctrl + Enter', 'enter'], ['↑ ↓ ← →', 'move'], [`Enter / ${t('space')}`, 'open'], ['F2', 'cellActions'], ['Ctrl + C / X / V', 'clipboard'], ['Delete', 'remove']] as const;
  return <div id="calendar-keyboard-help" role="status" className={styles.keyboardHelp}>
    <span className={styles.pointerHint}>{t('pointerHint')}</span>
    {shortcuts.map(([keys, action]) => <span className={styles.shortcut} key={keys}><kbd>{keys}</kbd><span>{t(action)}</span></span>)}
  </div>;
}

/** What a key asks of the focused cell; the workspace decides whether it applies. */
export type CalendarKeyCommand = 'copy' | 'cut' | 'paste' | 'remove' | 'clear';
const clipboardKeys: Partial<Record<string, CalendarKeyCommand>> = { c: 'copy', x: 'cut', v: 'paste' };

const selector = 'button[data-calendar-focus]';
const shown = (node: HTMLElement) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden' && !node.closest('[hidden], [inert]');
const buttons = (node: Element | null | undefined) => [...(node?.querySelectorAll<HTMLButtonElement>(selector) ?? [])].filter(button => !button.disabled && shown(button));

function reveal(table: HTMLTableElement | null, button: HTMLButtonElement) {
  const cell = button.closest('td, th') ?? button;
  button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const scroller = table?.parentElement;
  const rowLabel = button.closest('tr')?.querySelector('th');
  const header = table?.querySelector('thead th');
  if (!scroller || !rowLabel || !header) return;
  const bounds = cell.getBoundingClientRect();
  const left = rowLabel.getBoundingClientRect().right;
  const top = header.getBoundingClientRect().bottom;
  if (cell.tagName === 'TD' && bounds.left < left) scroller.scrollLeft -= left - bounds.left + 2;
  if (bounds.top < top) scroller.scrollTop -= top - bounds.top + 2;
}

/** One body tab stop; the native role filter keeps its separate tab stop. */
export function useCalendarKeyboard(table: RefObject<HTMLTableElement | null>, busy: boolean, preferredDay: string, onCommand: (command: CalendarKeyCommand, button: HTMLButtonElement) => boolean, grid: unknown) {
  const active = useRef<{ key: string; cell: string } | null>(null);
  const modeCell = useRef<string | null>(null);
  const blocked = useRef(busy);
  const press = useRef<(Press & { button: HTMLButtonElement }) | null>(null);
  const [mode] = useState(createMode);

  function endActions() { modeCell.current = null; mode.set(false); table.current?.removeAttribute('data-cell-actions'); }
  function remember(button: HTMLButtonElement) {
    const cell = button.closest<HTMLElement>('[data-calendar-cell]')?.dataset.calendarCell ?? '';
    if (modeCell.current && modeCell.current !== cell) endActions();
    active.current = { key: button.dataset.calendarFocus!, cell };
    for (const previous of table.current?.querySelectorAll<HTMLButtonElement>(`${selector}[tabindex="0"]`) ?? []) previous.tabIndex = -1;
    button.tabIndex = 0;
  }
  function focus(button: HTMLButtonElement | undefined) {
    if (!button || blocked.current) return;
    remember(button);
    button.focus({ preventScroll: true });
    reveal(table.current, button);
  }
  useLayoutEffect(() => {
    blocked.current = busy;
    const all = buttons(table.current);
    const valid = busy ? [] : all;
    const target = valid.find(button => button.dataset.calendarFocus === active.current?.key)
      ?? valid.find(button => button.closest<HTMLElement>('[data-calendar-cell]')?.dataset.calendarCell === active.current?.cell)
      ?? valid.find(button => button.closest<HTMLElement>('[data-calendar-date]')?.dataset.calendarDate === preferredDay)
      ?? valid[0];
    for (const button of table.current?.querySelectorAll<HTMLButtonElement>(selector) ?? []) button.tabIndex = button === target ? 0 : -1;
    if (target) remember(target);
    else if (modeCell.current) endActions();
    // Choose a valid tab stop after the grid's buttons change, without stealing
    // focus from navigation. Only then: measuring every button on each render
    // (a dialog opening, a menu) cost a layout pass per cell.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `grid` is the rendered rows, the signal itself
  }, [busy, preferredDay, grid]);
  useEffect(() => {
    function enter(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey || !event.ctrlKey || event.metaKey || event.key !== 'Enter' || blocked.current) return;
      const origin = event.target;
      if (origin instanceof HTMLElement && (origin.isContentEditable || origin.closest('input, textarea, select, [role="textbox"], [role="combobox"], [role="menu"]'))) return;
      if ([...document.querySelectorAll<HTMLElement>('dialog[open], [aria-modal="true"], [role="menu"], [popover]:popover-open')].some(shown)) return;
      const target = table.current?.querySelector<HTMLButtonElement>(`${selector}[tabindex="0"]`);
      if (!target || target.disabled || !shown(target)) return;
      event.preventDefault();
      target.focus({ preventScroll: true });
      reveal(table.current, target);
    }
    window.addEventListener('keydown', enter);
    return () => window.removeEventListener('keydown', enter);
  }, [table]);
  // React has no Safari force events, and the release may land outside the grid.
  // A double-click's second click is swallowed by the surface the first opened
  // (`useSecondClickGuard`), not here.
  useEffect(() => {
    // Safari: a firm press over the grid must not start Look Up.
    function lookUp(event: Event) { if (event.target instanceof Node && table.current?.contains(event.target)) event.preventDefault(); }
    function down(event: globalThis.MouseEvent) {
      const force = (event as globalThis.MouseEvent & { webkitForce?: number }).webkitForce;
      if (press.current && force !== undefined) press.current.force = force;
    }
    function up(event: globalThis.PointerEvent) { if (press.current) press.current.up = event.timeStamp; }
    function cancel() { press.current = null; }
    window.addEventListener('webkitmouseforcewillbegin', lookUp, true);
    window.addEventListener('mousedown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    return () => {
      window.removeEventListener('webkitmouseforcewillbegin', lookUp, true);
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
    };
  }, [table]);

  function onFocusCapture(event: FocusEvent<HTMLTableElement>) {
    if (event.target instanceof HTMLButtonElement && event.target.matches(selector)) {
      remember(event.target);
      // Pointer focus happens between down and click: scrolling here can move
      // the target away before release. Keyboard entry still reveals the cell.
      if (event.target.matches(':focus-visible')) reveal(table.current, event.target);
    }
    else endActions();
  }
  // Only pointer activation in roster cells is changed; headings and person
  // labels retain their own click behavior. A tap selects the shift or cell
  // under the pointer, a physical click also opens it. Keyboard
  // clicks and touch/pen taps activate as before.
  function onPointerDownCapture(event: PointerEvent<HTMLTableElement>) {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(selector) : null;
    press.current = event.button === 0 && button?.closest('td[data-calendar-cell]')
      ? { pointerType: event.pointerType, down: event.timeStamp, button } : null;
  }
  function onClickCapture(event: MouseEvent<HTMLTableElement>) {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(selector) : null;
    if (event.button !== 0 || !button || press.current?.button !== button) return;
    const safari = globalThis.MouseEvent as unknown as { WEBKIT_FORCE_AT_MOUSE_DOWN?: number };
    const choice = chooseClick(press.current, event.detail, safari.WEBKIT_FORCE_AT_MOUSE_DOWN);
    if (choice === 'native') return;
    if (choice === 'select') { event.preventDefault(); event.stopPropagation(); }
    if (blocked.current || button.disabled) return;
    endActions();
    remember(button);
    // Focus first: an opening surface returns focus to what was focused.
    button.focus({ preventScroll: true });
  }
  function onBlurCapture(event: FocusEvent<HTMLTableElement>) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) endActions();
  }
  // Ctrl or Cmd, as in a spreadsheet; Backspace is the Mac's Delete key.
  function command(event: KeyboardEvent<HTMLTableElement>, button: HTMLButtonElement) {
    if (event.shiftKey || event.repeat) return false;
    const kind = event.ctrlKey || event.metaKey ? clipboardKeys[event.key.toLowerCase()]
      : event.key === 'Delete' || event.key === 'Backspace' ? 'remove'
      : event.key === 'Escape' && !modeCell.current ? 'clear' : undefined;
    if (!kind || !onCommand(kind, button)) return false;
    event.preventDefault();
    return true;
  }
  function onKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    const button = event.target;
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey
      || !(button instanceof HTMLButtonElement) || !button.matches(selector) || blocked.current) return;
    if (command(event, button)) return;
    if (event.metaKey || (event.ctrlKey && event.key !== 'Home' && event.key !== 'End')) return;
    const cell = button.closest<HTMLTableCellElement>('td, th');
    const row = cell?.parentElement;
    if (!cell || !row) return;
    if (cell.tagName === 'TH' && event.key === 'F2') return;
    if (event.key === 'F2' || (event.key === 'Escape' && modeCell.current)) {
      event.preventDefault();
      if (event.repeat) return;
      if (modeCell.current) endActions();
      else { modeCell.current = cell.dataset.calendarCell!; mode.set(true); table.current?.setAttribute('data-cell-actions', 'true'); }
      return;
    }
    if (modeCell.current && ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Tab'].includes(event.key)) {
      event.preventDefault();
      const actions = buttons(cell), index = actions.indexOf(button);
      const backwards = event.key === 'ArrowLeft' || event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey);
      focus(actions[(index + (backwards ? -1 : 1) + actions.length) % actions.length]);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const rows = [...(table.current?.querySelectorAll<HTMLTableRowElement>('tbody tr') ?? [])];
    const cells = [...row.querySelectorAll<HTMLTableCellElement>('td')];
    let candidates: Element[] = [];
    if (event.key === 'Home') candidates = event.ctrlKey ? rows.flatMap(item => [...item.querySelectorAll('td')]) : cells;
    if (event.key === 'End') candidates = event.ctrlKey ? rows.flatMap(item => [...item.querySelectorAll('td')]).reverse() : cells.toReversed();
    if (event.key === 'ArrowLeft' && cell.tagName === 'TD') candidates = [row.querySelector('th')!, ...cells.slice(0, cells.indexOf(cell))].filter(Boolean).reverse();
    if (event.key === 'ArrowRight') candidates = cells.slice(cells.indexOf(cell) + 1);
    const rowIndex = rows.indexOf(row as HTMLTableRowElement);
    if (event.key === 'ArrowUp') candidates = rows.slice(0, rowIndex).reverse().map(item => item.children[cell.cellIndex]).filter(Boolean);
    if (event.key === 'ArrowDown') candidates = rows.slice(rowIndex + 1).map(item => item.children[cell.cellIndex]).filter(Boolean);
    for (const candidate of candidates) {
      const target = buttons(candidate)[0];
      if (target) { focus(target); break; }
    }
  }
  function focusCurrent() { focus(buttons(table.current).find(button => button.tabIndex === 0)); }
  return { focusCurrent, mode, onPointerDownCapture, onClickCapture, onFocusCapture, onBlurCapture, onKeyDown };
}
