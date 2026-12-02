'use client';

import { useLayoutEffect, useRef, type JSX, type KeyboardEvent } from 'react';
import type { GridShift } from '../../server/grid';
import { captureExitShell } from './exit-shell';

export type CalendarMenuTarget =
  | { kind: 'shift'; shift: GridShift; roleId: string; personId: string; day: string }
  | { kind: 'cell'; roleId: string; personId: string; day: string };
export type CalendarCommand = {
  id: string; label: string; keys?: string; disabled?: boolean;
  danger?: boolean; groupStart?: boolean; run: () => void;
};

export function CalendarContextMenu({ anchor, trigger, keyboard, commands, onClose, className }: {
  anchor: { x: number; y: number } | DOMRect; keyboard: boolean;
  trigger: HTMLElement;
  commands: CalendarCommand[]; onClose: (selected: boolean) => void; className: string;
}): JSX.Element {
  const menu = useRef<HTMLDivElement>(null);
  const selected = useRef(false);
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];

  useLayoutEffect(() => {
    const element = menu.current!;
    selected.current = false;
    element.showPopover();
    const x = anchor.x, y = 'bottom' in anchor ? anchor.bottom : anchor.y;
    // A right-button release on the rounded corner counts as outside the popover.
    // Put the pointer just inside its padding so opening cannot light-dismiss it.
    const inset = keyboard ? 0 : 4;
    const left = Math.max(0, Math.min(x - inset, window.innerWidth - element.offsetWidth));
    const top = Math.max(0, Math.min(y - inset, window.innerHeight - element.offsetHeight));
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    // It grows out of the pointer, wherever the edges pushed it.
    element.style.transformOrigin = `${x - left}px ${y - top}px`;
    const exit = captureExitShell(element);
    items()[0]?.focus({ preventScroll: true });
    const hide = () => element.hidePopover();
    const scrolled = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(trigger)) hide();
    };
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', hide);
      element.hidePopover();
      requestAnimationFrame(() => { if (!element.isConnected) exit?.(); });
    };
  }, [anchor, keyboard, trigger]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const list = items(), at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    list[(next + list.length) % list.length]?.focus();
  }

  return <div
    ref={menu} popover="auto" role="menu" data-instant={keyboard || undefined}
    onToggle={event => { if (event.newState === 'closed' && !selected.current) onClose(false); }}
    onKeyDown={navigate}
    className={`${className} fixed m-0 min-w-44 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-1rem)] overflow-auto rounded-md border border-zinc-300 bg-zinc-50 p-1 text-zinc-950 motion-safe:transition-[opacity,transform] motion-safe:duration-[var(--motion-enter-duration)] motion-safe:ease-[var(--motion-enter-ease)] motion-safe:starting:open:transform-[scale(.95)] motion-safe:starting:open:opacity-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50`}
  >
    {commands.map(command => <div key={command.id} role="none" className={command.groupStart ? 'mt-1 border-t border-zinc-300 pt-1 dark:border-zinc-700' : undefined}>
      <button
        type="button" role="menuitem" tabIndex={-1} disabled={command.disabled}
        className={`flex min-h-11 w-full items-center gap-6 rounded-sm px-3 text-left text-sm outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-accent hover:underline hover:underline-offset-4 disabled:opacity-50 ${command.danger ? 'text-red-700 dark:text-red-300' : ''}`}
        onClick={() => {
          selected.current = true;
          menu.current?.hidePopover();
          onClose(true);
          command.run();
        }}
      >
        <span className="flex-1">{command.label}</span>
        {command.keys && <kbd className="text-xs text-zinc-600 dark:text-zinc-400">{command.keys}</kbd>}
      </button>
    </div>)}
  </div>;
}
