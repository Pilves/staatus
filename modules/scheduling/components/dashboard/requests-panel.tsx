'use client';

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { createPortal, flushSync } from 'react-dom';
import { WarningCircle, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { nextRowAction } from '@/components/kit/move-on';
import { usePressMotion } from '@/components/kit/native/use-press-motion';
import { useSheetMotion } from '@/components/kit/native/use-sheet-motion';
import { useRequestsStage } from '@/components/kit/native/requests-stage';
import styles from '@/components/kit/panel.module.css';

/** What an approval leaves to do: the published shifts it took the person off. */
export type Cover = { message: string; link: string; href: string };

const Queue = createContext<(from: Element, cover?: Cover, hide?: (height: number) => void, rowId?: string) => void>(() => {});
const HiddenRows = createContext<ReadonlySet<string>>(new Set());

/** For a decision in the panel's queue: call once it succeeded (§3.9 "one action"). */
export function useQueueMoveOn() {
  return useContext(Queue);
}

/** Tear down a decided row immediately; its panel owns the empty exit shell. */
export function QueueRow({ id, className, children }: { id: string; className: string; children: ReactNode }) {
  const moveOn = useContext(Queue);
  const hidden = useContext(HiddenRows).has(id);
  const [height, setHeight] = useState<number | null>(null);
  const gone = hidden || height !== null;
  return <li className={className} style={gone ? { height: height ?? 0 } : undefined}
    aria-hidden={gone || undefined} inert={gone || undefined}>
    {!gone && <Queue value={(from, cover) => moveOn(from, cover, setHeight, id)}>{children}</Queue>}
  </li>;
}

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * "Requests & hours" on the Overview: a centered modal, as the shift editor
 * is (`components/schedule/shift-panel.tsx`). The native `<dialog>` supplies
 * what a `<details>` popover could not: Escape closes it, focus returns to the
 * button, and the calendar behind it is inert, so a tap beside the panel closes
 * it instead of opening a day. The contents stay server-rendered.
 *
 * A decision moves on by itself: focus goes to the next request's Approve, and
 * the decision that empties the queue closes the panel, so focus is back on the
 * button with the new count. An approval that leaves published shifts without
 * their person says so here, above the queue, because its row is gone after the
 * refresh; with nothing left to decide, focus goes to its link instead.
 *
 * `whenOpen` is mounted only while the panel is open: the header bell's
 * mark-read, so opening the panel is what marks its updates read.
 */
export function RequestsPanel({ label, title, closeLabel, decisionLabel, className, pendingCount = 0, trigger, iconOnly = false, floatingCount = true, closeParentDetails = false, whenOpen, children }: {
  label: string;
  title: string;
  closeLabel: string;
  decisionLabel: string;
  className: string;
  pendingCount?: number;
  trigger?: ReactNode;
  /** An icon-only trigger needs its full localized name as a hover title. */
  iconOnly?: boolean;
  floatingCount?: boolean;
  closeParentDetails?: boolean;
  whenOpen?: ReactNode;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (closeParentDetails) setPortal(document.body); }, [closeParentDetails]);
  const press = usePressMotion(triggerRef);
  const surface = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement, previous = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = previous; };
  }, [open]);
  const coverRegion = useRef<HTMLDivElement>(null);
  const focusCover = useRef(false);
  // `key` remounts the line, so a second identical notice is announced again.
  const [cover, setCover] = useState<(Cover & { key: number }) | null>(null);
  const [shells, setShells] = useState<{ id: number; top: number; left: number; width: number; height: number }[]>([]);
  const [hiddenRows, setHiddenRows] = useState<ReadonlySet<string>>(() => new Set());
  const [decisionsMade, setDecisionsMade] = useState(0);
  const [closedDecisions, setClosedDecisions] = useState(0);
  const shellId = useRef(0);
  const shellTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = shellTimers.current;
    return () => { timers.forEach(clearTimeout); timers.clear(); };
  }, []);

  function removeShell(id: number) {
    clearTimeout(shellTimers.current.get(id));
    shellTimers.current.delete(id);
    setShells((current) => current.filter((shell) => shell.id !== id));
  }

  useEffect(() => {
    if (!focusCover.current) return;
    focusCover.current = false;
    coverRegion.current?.querySelector('a')?.focus();
  }, [cover]);

  // The dialog shell can fade out, but request and notification contents may
  // contain personal data and must leave the DOM in the closing frame (8a).
  function closePanel() {
    shellTimers.current.forEach(clearTimeout);
    shellTimers.current.clear();
    flushSync(() => { setCover(null); setShells([]); setDecisionsMade(0); setOpen(false); });
    dialog.current?.close();
    returnTo.current?.focus();
    returnTo.current = null;
  }

  const drag = useSheetMotion(dialog, open, () => {
    closePanel();
    return !dialog.current?.open;
  }, false, triggerRef);
  useRequestsStage(open);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const measure = () => {
      if (el.open && el.offsetHeight > 0) el.style.setProperty('--native-sheet-exit-height', `${el.offsetHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  function moveOn(from: Element, next?: Cover, hide?: (height: number) => void, rowId?: string) {
    const row = from.closest('li');
    const rows = [...(dialog.current?.querySelectorAll('li') ?? [])];
    const action = ':is([data-decision="approve"], [data-decision="decline"], [data-approval-error] a)';
    const target = row && nextRowAction(row, rows, action);
    // An in-flight decision is still a request even while its buttons are disabled.
    const remains = rows.some(other => other !== row && other.querySelector(action));
    if (next) {
      if (!target) focusCover.current = true;
      // The warning can change row positions, so mount it before measuring.
      flushSync(() => setCover((last) => ({ ...next, key: (last?.key ?? 0) + 1 })));
    }
    if (target) target.focus();
    else if (!next && remains) dialog.current?.querySelector<HTMLElement>(`#${CSS.escape(titleId)}`)?.focus();
    else if (!next) {
      if (rowId) flushSync(() => setHiddenRows((current) => new Set(current).add(rowId)));
      closePanel();
      flushSync(() => setClosedDecisions((current) => current + 1));
      return;
    }
    if (row && hide && surface.current) {
      const bounds = row.getBoundingClientRect();
      const parent = surface.current.getBoundingClientRect();
      // The dialog scales during entry; convert viewport rectangles back to
      // the surface's local coordinates so the shell tracks the row at once.
      const scale = parent.width / surface.current.offsetWidth || 1;
      const { top, left, width, height } = {
        top: (bounds.top - parent.top) / scale, left: (bounds.left - parent.left) / scale,
        width: bounds.width / scale, height: bounds.height / scale,
      };
      const id = ++shellId.current;
      flushSync(() => {
        hide(height);
        if (rowId) setHiddenRows((current) => new Set(current).add(rowId));
        setDecisionsMade((current) => current + 1);
        setShells((current) => [...current, { id, top, left, width, height }]);
      });
      // A canceled animation need not dispatch animationend.
      shellTimers.current.set(id, setTimeout(() => removeShell(id), 1000));
    }
  }

  const sheet = <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => { if (!dialog.current?.open) { setCover(null); setOpen(false); } }}
        onCancel={(event) => { event.preventDefault(); closePanel(); }}
        // A click on the backdrop targets the dialog itself; one inside targets its content.
        // A link closes it too: the page it opens keeps this header, and the panel with it, mounted.
        // One opened in another tab or window leaves this page, and the panel, as they were.
        onClick={(event) => {
          const navigates = event.target instanceof Element && event.target.closest('a[href]') !== null
            && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
          if (event.target === dialog.current || navigates) closePanel();
        }}
        className="native-surface native-sheet native-driven m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-hidden border border-zinc-200 p-0 text-zinc-950 backdrop:bg-zinc-950/60 sm:m-auto sm:w-[min(560px,calc(100vw-24px))] dark:border-zinc-800 dark:text-zinc-50"
      >
        <div className="native-sheet-surface max-h-[90dvh] overflow-y-auto">
        <div ref={surface} className="relative flex flex-col px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2 sm:pt-5">
          {open && <div aria-hidden data-native-handle {...drag} className="native-sheet-handle -mx-5 flex h-11 shrink-0 items-center justify-center px-5 sm:hidden"><span className="h-1.5 w-10 rounded-[var(--native-radius-sheet)] bg-zinc-300 dark:bg-zinc-700" /></div>}
          <div className="flex items-start justify-between gap-4">
            <h2 id={titleId} tabIndex={-1} className="text-xl font-medium">{title}</h2>
            <button
              type="button"
              onClick={closePanel}
              title={closeLabel}
              className="-m-2 inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <X size={20} {...icon} />
              <span className="sr-only">{closeLabel}</span>
            </button>
          </div>
          {open && <><div ref={coverRegion} role="status">
            {cover && (
              <p key={cover.key} className="mt-3 flex flex-wrap items-center gap-x-3 text-sm leading-6">
                <span className="flex items-start gap-1.5 font-medium text-amber-900 dark:text-amber-200">
                  <WarningCircle size={16} {...icon} className="mt-1 shrink-0" />
                  {cover.message}
                </span>
                <Link href={cover.href} className={linkClass}>{cover.link}</Link>
              </p>
            )}
          </div>
          <HiddenRows value={hiddenRows}><Queue value={moveOn}>{children}</Queue></HiddenRows>
          <div role="status" className="sr-only">{decisionsMade > 0 && <span key={decisionsMade}>{decisionLabel}</span>}</div>
          {shells.map(({ id, ...bounds }) => <div key={id} aria-hidden="true" inert data-exit-shell
            className={styles.rowExit} style={bounds}
            onAnimationEnd={() => removeShell(id)} />)}
          {whenOpen}</>}
        </div>
        </div>
      </dialog>;

  return (
    <>
      <button ref={triggerRef} type="button" aria-haspopup="dialog" aria-label={label} title={iconOnly ? label : undefined} {...(iconOnly ? press : {})} onClick={() => {
        setClosedDecisions(0);
        if (closeParentDetails && portal) {
          const details = triggerRef.current?.closest('details');
          if (details?.open) { returnTo.current = details.querySelector(':scope > summary'); details.open = false; }
        }
        dialog.current?.showModal(); setOpen(true);
      }} className={`${styles.trigger} ${className}`}>
        {trigger ?? (pendingCount > 0 ? title : label)}
        {pendingCount > 0 && <span aria-hidden="true" className={`${trigger && floatingCount ? 'absolute -right-0.5 -top-0.5' : 'ml-2'} inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 font-mono text-xs font-medium text-[var(--on-accent)] no-underline`}>{pendingCount}</span>}
      </button>
      <div role="status" className="sr-only">{closedDecisions > 0 && <span key={closedDecisions}>{decisionLabel}</span>}</div>
      {portal ? createPortal(sheet, portal) : sheet}
    </>
  );
}
