'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import styles from './motion.module.css';

// Keep replacement surfaces interactive and never cover them with an old shell.
const revisions = new WeakMap<HTMLElement, number>();
const shells = new WeakMap<HTMLElement, Set<HTMLElement>>();

/** The old content unmounts immediately; only a non-interactive empty surface fades. */
export function MotionSurface({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const parent = element?.parentElement;
    if (!element || !parent) return;
    revisions.set(parent, (revisions.get(parent) ?? 0) + 1);
    for (const shell of shells.get(parent) ?? []) shell.remove();
    shells.delete(parent);
    return () => {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const revision = revisions.get(parent);
      const dialog = element.closest<HTMLDialogElement>('dialog[open]');
      // React removes the content during this commit; microtasks run before
      // paint and Strict Mode's effect replay leaves the original connected.
      queueMicrotask(() => {
        if (element.isConnected || !parent.isConnected || revisions.get(parent) !== revision) return;
        const shell = document.createElement('div');
        shell.setAttribute('aria-hidden', 'true');
        shell.dataset.attendanceExit = '';
        Object.assign(shell.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, pointerEvents: 'none', zIndex: '2147483646', background: 'var(--color-zinc-200)', borderRadius: '.5rem' });
        (dialog?.isConnected && dialog.open ? dialog : document.body).appendChild(shell);
        const live = shells.get(parent) ?? new Set<HTMLElement>();
        live.add(shell); shells.set(parent, live);
        const tokens = getComputedStyle(document.documentElement);
        const token = tokens.getPropertyValue('--motion-exit-duration').trim();
        const amount = parseFloat(token);
        const duration = Number.isFinite(amount) && amount > 0 ? amount * (token.endsWith('ms') ? 1 : 1000) : 100;
        const remove = () => { shell.remove(); live.delete(shell); if (!live.size && shells.get(parent) === live) shells.delete(parent); };
        shell.animate([{ opacity: .35 }, { opacity: 0 }], { duration, easing: tokens.getPropertyValue('--motion-exit-ease').trim() }).finished.then(remove, remove);
      });
    };
  }, []);
  return <div ref={ref} className={`${styles.enter} ${styles.surface} ${className}`}>{children}</div>;
}

/** Visible progress waits; the request and its accessible busy state do not. */
export function useDelayedPending(pending: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const token = getComputedStyle(document.documentElement).getPropertyValue('--motion-loading-delay').trim();
    const delay = parseFloat(token) * (token.endsWith('ms') ? 1 : 1000);
    const timer = window.setTimeout(() => setVisible(true), Number.isFinite(delay) ? delay : 150);
    return () => { window.clearTimeout(timer); setVisible(false); };
  }, [pending]);
  return pending && visible;
}

/** Restore focus after an action removes its control, only while it still owns focus. */
export function useActionFocus(root: RefObject<HTMLElement | null>, target: RefObject<HTMLElement | null>) {
  const owned = useRef(false);
  const restore = useRef(false);
  useEffect(() => {
    const track = (event: Event) => {
      if (event.type === 'focusin' && event.target === document.body) return;
      owned.current = Boolean(root.current?.contains(event.target as Node));
    };
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('focusin', track, true);
    return () => { document.removeEventListener('pointerdown', track, true); document.removeEventListener('focusin', track, true); };
  }, [root]);
  useLayoutEffect(() => {
    if (restore.current && target.current) { restore.current = false; target.current.focus(); }
  });
  return () => {
    restore.current = document.hasFocus() && Boolean(root.current?.contains(document.activeElement) || (owned.current && document.activeElement === document.body));
  };
}
