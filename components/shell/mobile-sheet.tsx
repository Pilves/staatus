'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CaretRight, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './mobile-sheet.module.css';

export const mobileRowClass = 'flex min-h-14 w-full items-center gap-3 border-b border-zinc-200 py-2 text-left text-sm last:border-0 focus-visible:outline-2 focus-visible:outline-accent dark:border-zinc-800';
export const mobileTileClass = 'inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent';

/** Native modal shared by the staff's mobile menus, with employee-style rows. */
export function MobileSheet({ title, trigger, triggerClassName, children, current, labelled }: {
  title: string; trigger: ReactNode; triggerClassName?: string;
  children: (close: () => void) => ReactNode; current?: boolean;
  /** The trigger shows its own text, which then is its accessible name (WCAG 2.5.3). */
  labelled?: boolean;
}) {
  const t = useTranslations('Kit');
  const ref = useRef<HTMLDialogElement>(null), button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement, previous = root.style.overflow;
    const dialog = ref.current;
    root.style.overflow = 'hidden';
    return () => { dialog?.close(); root.style.overflow = previous; };
  }, [open]);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button ref={button} type="button" className={`${styles.trigger} ${triggerClassName ?? ''}`} aria-label={labelled ? undefined : title} title={labelled ? undefined : title} aria-haspopup="dialog" aria-expanded={open} data-current={current || undefined}
      onClick={() => { ref.current?.showModal(); setOpen(true); }}>{trigger}</button>
    <dialog ref={ref} aria-labelledby={id} onClose={() => { if (!ref.current?.open) setOpen(false); }} onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === ref.current) close(); }}
      className={`${styles.sheet} m-0 mt-auto max-h-[85dvh] w-full max-w-none overflow-y-auto overscroll-contain rounded-t-2xl bg-zinc-50 p-0 text-zinc-950 backdrop:bg-zinc-950/40 sm:m-auto sm:max-w-sm sm:rounded-2xl dark:bg-zinc-950 dark:text-zinc-50`}>
      <div className="px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div aria-hidden className="mx-auto h-1 w-8 rounded-full bg-zinc-300 sm:hidden dark:bg-zinc-700" />
        <div className="my-3 flex items-center justify-between gap-4">
          <h2 id={id} className="text-xl font-medium">{title}</h2>
          <button type="button" onClick={close} aria-label={t('close')} className="inline-flex size-11 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-accent"><X size={20} {...icon} /></button>
        </div>
        {children(close)}
      </div>
    </dialog>
  </>;
}

export function MobileMenuLink({ href, label, glyph, close, current }: { href: string; label: string; glyph: ReactNode; close: () => void; current?: boolean }) {
  return <Link href={href} onClick={close} aria-current={current ? 'page' : undefined} className={mobileRowClass}>
    <span className={mobileTileClass}>{glyph}</span><span className="min-w-0 flex-1">{label}</span><CaretRight size={16} {...icon} />
  </Link>;
}
