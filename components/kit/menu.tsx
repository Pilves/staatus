'use client';

import { Fragment, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type ToggleEvent } from 'react';
import Link from 'next/link';
import { flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Check, DotsThree } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './menu.module.css';
import { usePressMotion } from './native/use-press-motion';

export type MenuItem = {
  label: string;
  /** Optional decorative icon alongside the visible label. */
  icon?: ReactNode;
  /** A link item. Same-page `?param=` links open a `Panel` with that `param`. */
  href?: string;
  download?: boolean;
  /** A button item. From a server component this must be a server action. */
  onSelect?: () => unknown;
  /** Marks the item that is already in effect (e.g. the current language). */
  current?: boolean;
  /** Draws a divider above this item, starting a new group. */
  groupStart?: boolean;
  /** Asks first, inside the same popover: "Remove barista?" [Remove] [Cancel]. */
  danger?: { question: string; confirm: string };
};

// Tailwind v4's `hover:` already sits behind `@media (hover: hover)` (DESIGN_RULES §6).
const itemClass = 'flex min-h-11 w-full touch-manipulation items-center gap-2 rounded-[var(--native-radius-small)] px-3 text-left text-sm outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-accent hover:underline hover:underline-offset-4';

/**
 * The `⋯` menu behind every row and the account menu.
 *
 * Built on the popover API: the browser supplies the top layer (nothing clips
 * it), light dismiss on an outside click and Escape. What it does not supply is
 * placement and the WAI-ARIA menu button pattern (roles, arrow keys, Tab
 * closing), which is the code below.
 *
 * It opens from the trigger's corner without delaying focus or input.
 */
export function Menu({
  label,
  items,
  trigger,
  triggerClassName,
  heading,
  sensitive = false,
  showTitle = false,
}: {
  /** Accessible name of the trigger, e.g. "Actions for barista". */
  label: string;
  items: MenuItem[];
  /** Visible trigger content; the default is the ⋯ icon. */
  trigger?: ReactNode;
  triggerClassName?: string;
  /** Non-interactive text above the items, e.g. who is signed in. Arrow keys skip it. */
  heading?: string;
  /** Remove contents at the first exit frame, leaving the empty surface to fade. */
  sensitive?: boolean;
  /** Show the accessible name as a native tooltip. */
  showTitle?: boolean;
}) {
  const t = useTranslations('Kit');
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const press = usePressMotion(button);
  const pendingFocus = useRef<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [contentsOpen, setContentsOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  // Every item is out of the Tab order (tabindex -1): focus moves between them by arrow keys only.
  const focusables = () => Array.from(popover.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const hide = () => popover.current?.hidePopover();
  // The popover is placed once, so only a scroll that moves its trigger strands
  // it: the page, or a box holding the trigger. Another box scrolling itself,
  // such as the schedule grid opening on today as it loads, leaves it in place.
  const scrolled = useCallback((event: Event) => {
    if (event.target instanceof Node && event.target.contains(button.current)) popover.current?.hidePopover();
  }, []);
  useEffect(() => () => {
    window.removeEventListener('scroll', scrolled, { capture: true });
    if (sensitive && pendingFocus.current !== null) cancelAnimationFrame(pendingFocus.current);
  }, [scrolled, sensitive]);

  function place(event: ToggleEvent<HTMLDivElement>) {
    const surface = event.currentTarget.querySelector<HTMLElement>('.native-menu-surface');
    if (surface && event.newState === 'closed') {
      // Preserve only geometry for the inert exit; never retain sensitive rows.
      surface.style.setProperty('--native-exit-width', `${surface.offsetWidth}px`);
      surface.style.setProperty('--native-exit-height', `${surface.offsetHeight}px`);
      if (surface.contains(document.activeElement)) button.current?.focus({ preventScroll: true });
      surface.inert = true;
    } else if (surface) surface.inert = false;
    if (!sensitive && event.newState === 'open') {
      if (pendingFocus.current !== null) {
        cancelAnimationFrame(pendingFocus.current);
        pendingFocus.current = null;
      }
      flushSync(() => setConfirming(null));
    }
    if (sensitive) {
      if (event.newState === 'closed' && pendingFocus.current !== null) {
        cancelAnimationFrame(pendingFocus.current);
        pendingFocus.current = null;
      }
      if (event.newState === 'closed' && event.currentTarget.contains(document.activeElement)) {
        button.current?.focus({ preventScroll: true });
      }
      flushSync(() => {
        if (event.newState === 'closed') setConfirming(null);
        setContentsOpen(event.newState === 'open');
      });
    }
    if (event.newState !== 'open') return;
    const el = event.currentTarget;
    const rect = button.current!.getBoundingClientRect();
    const right = rect.left + rect.width / 2 > window.innerWidth / 2;
    const up = rect.bottom > window.innerHeight * 0.6;
    el.style.left = right ? 'auto' : `${rect.left}px`;
    el.style.right = right ? `${window.innerWidth - rect.right}px` : 'auto';
    el.style.top = up ? 'auto' : `${rect.bottom + 4}px`;
    el.style.bottom = up ? `${window.innerHeight - rect.top + 4}px` : 'auto';
    el.style.transformOrigin = `${up ? 'bottom' : 'top'} ${right ? 'right' : 'left'}`;
    // A long menu (the Week plan's days) scrolls inside the viewport instead of running off a short phone screen.
    el.style.maxHeight = `${(up ? rect.top : window.innerHeight - rect.bottom) - 12}px`;
  }

  function toggled(event: ToggleEvent<HTMLDivElement>) {
    setExpanded(event.currentTarget.matches(':popover-open'));
    if (sensitive && event.currentTarget.matches(':popover-open') !== (event.newState === 'open')) return;
    if (event.newState === 'open') {
      // Focusing an item must not trigger the scroll listener that dismisses us.
      if (!sensitive || !event.currentTarget.contains(document.activeElement)) focusables()[0]?.focus({ preventScroll: true });
      window.addEventListener('scroll', scrolled, { capture: true });
    } else {
      window.removeEventListener('scroll', scrolled, { capture: true });
      setConfirming(null);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Closing first returns focus to the trigger, so Tab then moves on from there.
    if (event.key === 'Tab') return hide();
    const list = focusables();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (move === undefined) return;
    event.preventDefault();
    list[(move + list.length) % list.length]?.focus();
  }

  function select(index: number) {
    const item = items[index];
    if (item.danger && confirming !== index) {
      // A sensitive confirmation must not leave focus on the removed menu item
      // until the next frame: Escape can close it during that gap.
      if (sensitive) {
        flushSync(() => setConfirming(index));
        focusables()[1]?.focus({ preventScroll: true });
      } else {
        setConfirming(index);
        pendingFocus.current = requestAnimationFrame(() => { pendingFocus.current = null; focusables()[1]?.focus(); });
      }
      return;
    }
    hide();
    item.onSelect?.();
  }

  const asking = confirming === null ? null : items[confirming];

  return (
    <>
      <button
        ref={button}
        type="button"
        {...press}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-label={label}
        title={showTitle ? label : undefined}
        className={`${styles.trigger} ${triggerClassName ?? 'inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-[var(--native-radius-small)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'}`}
      >
        {trigger ?? <DotsThree size={20} weight="bold" {...icon} />}
      </button>
      <div
        ref={popover}
        id={id}
        popover="auto"
        onBeforeToggle={place}
        onToggle={toggled}
        onKeyDown={onKeyDown}
        className={`${styles.popover} native-surface native-menu fixed m-0 min-w-44 max-w-[calc(100vw-2rem)] overflow-y-auto border border-zinc-300 p-1 text-zinc-950 dark:border-zinc-700 dark:text-zinc-50`}
      >
        <div className="native-menu-surface">
        {(!sensitive || contentsOpen) && (asking?.danger ? (
          <div className="p-2">
            <p id={`${id}-question`} className="px-1 pb-2 text-sm font-medium">{asking.danger.question}</p>
            <div role="menu" aria-labelledby={`${id}-question`} className="flex gap-2">
              <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(confirming!)} className={`${itemClass} justify-center font-medium text-red-700 dark:text-red-300`}>
                {asking.danger.confirm}
              </button>
              <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
                if (sensitive) {
                  const previous = confirming;
                  if (pendingFocus.current !== null) { cancelAnimationFrame(pendingFocus.current); pendingFocus.current = null; }
                  flushSync(() => setConfirming(null));
                  if (previous !== null && popover.current?.matches(':popover-open')) focusables()[previous]?.focus({ preventScroll: true });
                } else setConfirming(null);
              }} className={`${itemClass} justify-center`}>
                {t('cancel')}
              </button>
            </div>
          </div>
        ) : (
          <>
          {heading && <p id={`${id}-heading`} className="mb-1 border-b border-zinc-300 px-3 py-2 text-sm text-zinc-600 [overflow-wrap:anywhere] dark:border-zinc-700 dark:text-zinc-400">{heading}</p>}
          <ul role="menu" aria-label={label} aria-describedby={heading ? `${id}-heading` : undefined}>
            {items.map((item, index) => {
              const content = (
                <>
                  {item.icon}
                  <span className="flex-1">{item.label}</span>
                  {item.current && <Check size={16} {...icon} />}
                </>
              );
              return (
                // Index, not label: a business name can repeat or match a language name.
                <Fragment key={index}>
                {item.groupStart && <li role="separator" className="my-1 border-t border-zinc-300 dark:border-zinc-700" />}
                <li role="none">
                  {item.href && item.download ? (
                    // A file, not a page: `Link` would prefetch the route on sight.
                    <a href={item.href} download role="menuitem" tabIndex={-1} onClick={hide} className={itemClass}>
                      {content}
                    </a>
                  ) : item.href ? (
                    <Link
                      href={item.href}
                      role="menuitem"
                      tabIndex={-1}
                      aria-current={item.current ? 'true' : undefined}
                      onClick={hide}
                      className={itemClass}
                    >
                      {content}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      aria-current={item.current ? 'true' : undefined}
                      onClick={() => select(index)}
                      className={`${itemClass} ${item.danger ? 'text-red-700 dark:text-red-300' : ''}`}
                    >
                      {content}
                    </button>
                  )}
                </li>
                </Fragment>
              );
            })}
          </ul>
          </>
        ))}
        </div>
      </div>
    </>
  );
}
