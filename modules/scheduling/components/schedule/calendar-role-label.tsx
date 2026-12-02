'use client';

import { useEffect, useId, useRef, useState } from 'react';
import styles from './calendar-workspace.module.css';
import { fadeExitShell } from './exit-shell';

/** Keep a narrow roster label intact; the full job title remains touch-accessible. */
export function CalendarRoleLabel({ name, focusKey }: { name: string; focusKey?: string }) {
  const id = useId(), popup = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = () => popup.current?.hidePopover();
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => { window.removeEventListener('scroll', dismiss, true); window.removeEventListener('resize', dismiss); };
  }, [open]);
  return <>
    <strong className={styles.desktopRole}>{name}</strong>
    <button type="button" className={styles.roleLabelButton} tabIndex={-1} data-calendar-focus={focusKey} aria-controls={id} aria-expanded={open}
      onClick={event => {
        const anchor = event.currentTarget.getBoundingClientRect();
        const el = popup.current;
        if (!el) return;
        if (el.matches(':popover-open')) { el.hidePopover(); return; }
        el.showPopover();
        el.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - el.offsetWidth - 8))}px`;
        el.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, innerHeight - el.offsetHeight - 8))}px`;
      }}><span>{name}</span></button>
    <span ref={popup} id={id} popover="auto" className={styles.personPill} onBeforeToggle={event => { if (event.newState === 'closed') fadeExitShell(event.currentTarget); }} onToggle={event => setOpen(event.newState === 'open')}>{name}</span>
  </>;
}
