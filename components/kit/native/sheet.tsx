'use client';

import { useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { useSheetMotion } from './use-sheet-motion';

/** A native modal sheet: focus, Escape and the top layer stay browser-owned. */
export function Sheet({ dialog, open, close, labelledBy, children, origin }: {
  dialog: RefObject<HTMLDialogElement | null>; open: boolean; close: () => boolean; labelledBy: string; children: ReactNode; origin?: RefObject<HTMLElement | null>;
}) {
  const drag = useSheetMotion(dialog, open, close, true, origin);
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
  }, [dialog, open]);
  return <dialog ref={dialog} aria-labelledby={labelledBy}
    onClose={() => { if (!dialog.current?.open) close(); }}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}
    className="native-surface native-sheet native-driven m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-y-auto border border-zinc-300 p-0 text-zinc-950 backdrop:bg-zinc-950/60 sm:m-auto sm:max-w-sm dark:border-zinc-700 dark:text-zinc-50">
    <div inert={!open} className="native-sheet-surface">
      {open && <div className="px-6 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div aria-hidden data-native-handle {...drag} className="native-sheet-handle -mx-6 flex h-11 items-center justify-center px-6 sm:hidden"><span className="h-1.5 w-10 rounded-[var(--native-radius-sheet)] bg-zinc-300 dark:bg-zinc-700" /></div>
      {children}
      </div>}
    </div>
  </dialog>;
}
