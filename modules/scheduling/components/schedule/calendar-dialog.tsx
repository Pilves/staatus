'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { captureExitShell } from './exit-shell';
import { useSecondClickGuard } from './shift-panel';
import styles from './calendar-workspace.module.css';

export function CalendarError({ message, scroller, dismiss }: { message: string; scroller: RefObject<HTMLDivElement | null>; dismiss: (value: string) => void }) {
  const bubble = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = bubble.current;
    const grid = scroller.current;
    if (!node || !grid) return;
    const focused = document.activeElement;
    const anchor = focused instanceof HTMLElement && grid.contains(focused) ? focused : grid;
    const rect = anchor.getBoundingClientRect();
    node.showPopover();
    const width = node.offsetWidth, height = node.offsetHeight;
    node.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    node.style.top = `${Math.max(8, Math.min((anchor === grid ? rect.top : rect.bottom) + 4, window.innerHeight - height - 8))}px`;
    const action = () => dismiss('');
    // The event that caused the error must finish before listening for the next action.
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', action);
      document.addEventListener('keydown', action);
    }, 0);
    return () => { window.clearTimeout(timer); document.removeEventListener('pointerdown', action); document.removeEventListener('keydown', action); };
  }, [message, scroller, dismiss]);
  return <div ref={bubble} popover="manual" role="alert" className={styles.errorBubble}>{message}</div>;
}

export function Dialog({
  title,
  children,
  onClose,
  busy = false,
  compact = false,
}: {
  title: ReactNode;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  compact?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const secondClick = useSecondClickGuard();
  const t = useTranslations('ScheduleCalendar');
  const close = () => onClose();
  useLayoutEffect(() => {
    const element = ref.current;
    return () => {
      const exit = captureExitShell(element);
      // Strict Mode replays effects without removing the node.
      requestAnimationFrame(() => { if (element && !element.isConnected) exit?.(); });
    };
  }, []);
  useEffect(() => {
    const d = ref.current;
    // A pointer opening settles in; one from the keyboard appears at once.
    if (d && document.activeElement?.matches(':focus-visible')) d.dataset.instant = 'true';
    d?.showModal();
    secondClick.opened();
    d?.querySelector<HTMLButtonElement>('[data-primary-action]:not(:disabled)')?.focus();
    return () => d?.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opens once per mount; the guard object is stable
  }, []);
  useEffect(() => {
    const d = ref.current, active = document.activeElement;
    if (!compact || busy || !d?.open) return;
    if (!d.contains(active) || active === d || active?.tagName === 'H2' || (active instanceof HTMLButtonElement && active.disabled)) {
      d.querySelector<HTMLButtonElement>('[data-primary-action]:not(:disabled)')?.focus();
    }
  });
  return (
    <dialog
      ref={ref}
      className={`${styles.dialog} ${compact ? styles.compactDialog : ''}`}
      aria-labelledby="calendar-dialog-title"
      onMouseDownCapture={secondClick.swallow}
      onClickCapture={secondClick.swallow}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2 id="calendar-dialog-title" tabIndex={-1} autoFocus>{title}</h2>
        <button aria-label={t('close')} title={t('close')} disabled={busy} onClick={close}>
          <X size={20} {...icon} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
