'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Question } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './calendar-draft-help.module.css';
import { fadeExitShell } from './exit-shell';

/** Hover/focus previews the explanation; click pins it until dismissal. */
export function CalendarDraftHelp({ label, children }: { label: string; children: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const pinned = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const cancelClose = () => clearTimeout(timer.current);
  const show = () => { cancelClose(); popup.current?.showPopover(); };
  const closeIfTransient = () => {
    cancelClose();
    timer.current = setTimeout(() => {
      if (!pinned.current && document.activeElement !== button.current) popup.current?.hidePopover();
    }, 150);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return <div className={styles.help} onPointerEnter={show} onPointerLeave={closeIfTransient}>
    <button ref={button} type="button" className={styles.button} aria-label={label}
      aria-controls={id} aria-expanded={open} aria-describedby={open ? id : undefined}
      onFocus={show} onBlur={closeIfTransient}
      onClick={() => {
        pinned.current = !pinned.current;
        if (pinned.current) show(); else popup.current?.hidePopover();
      }}>
      <Question size={17} {...icon} />
    </button>
    <div ref={popup} id={id} popover="auto" role="note" aria-label={label} className={styles.note}
      onPointerEnter={cancelClose} onPointerLeave={closeIfTransient}
      onBeforeToggle={event => {
        if (event.newState !== 'open') { fadeExitShell(event.currentTarget); return; }
        if (!button.current) return;
        const rect = button.current.getBoundingClientRect();
        event.currentTarget.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 300))}px`;
        const above = rect.bottom > window.innerHeight / 2;
        event.currentTarget.style.top = above ? 'auto' : `${rect.bottom + 4}px`;
        event.currentTarget.style.bottom = above ? `${window.innerHeight - rect.top + 4}px` : 'auto';
      }}
      onToggle={event => {
        const shown = event.newState === 'open'; setOpen(shown);
        if (!shown) pinned.current = false;
      }}>
      {children}
    </div>
  </div>;
}
