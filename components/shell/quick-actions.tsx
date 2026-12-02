'use client';

import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CaretDown, CaretUp, Plus, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Sheet } from '@/components/kit/native/sheet';
import { usePressMotion } from '@/components/kit/native/use-press-motion';

export type QuickAction = { href: string; label: string; icon: ReactNode; count?: { value: number; label: string } };

/**
 * The portal's "+": one button in the nav that opens every personal action as
 * a sheet from the bottom of a phone (a centred dialog from 640 px). A native
 * modal `<dialog>`, as `Panel`, so the browser owns the focus trap, Escape and
 * the return of focus. The clock reuses the attendance form; other actions
 * link to the page that already does them.
 */
export function QuickActions({ label, actions, clock }: { label: string; actions: QuickAction[]; clock?: { label: string; icon: ReactNode; form: ReactNode } }) {
  const t = useTranslations('Kit');
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const press = usePressMotion(trigger);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = useCallback(() => { setOpen(false); dialog.current?.close(); return true; }, []);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-native-press
        {...press}
        onClick={() => { setOpen(true); dialog.current?.showModal(); }}
        className="inline-flex min-h-11 touch-manipulation items-center gap-2 rounded-[var(--native-radius-small)] text-sm [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent max-sm:min-h-14 max-sm:w-full max-sm:justify-center sm:rounded-[var(--native-radius-sheet)] sm:bg-accent sm:px-4 sm:font-medium sm:text-[var(--on-accent)]"
      >
        <span className="inline-flex size-11 items-center justify-center rounded-[var(--native-radius-sheet)] bg-accent text-[var(--on-accent)] sm:contents">
          <Plus size={22} weight="bold" {...icon} className="sm:size-4" />
        </span>
        <span className="max-sm:sr-only">{label}</span>
      </button>
      <Sheet dialog={dialog} open={open} close={close} labelledBy={titleId} origin={trigger}>
          <div className="mt-3 flex items-center justify-between gap-4">
            <h2 id={titleId} className="text-xl font-medium">{label}</h2>
            <button
              type="button"
              onClick={close}
              className="-m-2 inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-[var(--native-radius-small)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <X size={20} {...icon} />
              <span className="sr-only">{t('close')}</span>
            </button>
          </div>
          <ul className="mt-4">
            {clock && (
              <li>
                <details className="group">
                  <summary className="-mx-2 flex min-h-14 cursor-pointer touch-manipulation list-none items-center gap-4 rounded-[var(--native-radius-small)] px-2 text-base focus-visible:outline-2 focus-visible:outline-accent">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-[var(--native-radius-medium)] bg-accent/10 text-accent">{clock.icon}</span>
                    <span className="flex-1">{clock.label}</span>
                    <span className="native-disclosure-icons"><CaretDown size={16} {...icon} className="native-disclosure-closed" /><CaretUp size={16} {...icon} className="native-disclosure-open" /></span>
                  </summary>
                  {open && <div className="native-disclosure-reveal py-3">{clock.form}</div>}
                </details>
              </li>
            )}
            {actions.map((action) => (
              <li key={action.href}>
                <Link
                  href={action.href}
                  onClick={close}
                  className="-mx-2 flex min-h-14 touch-manipulation items-center gap-4 rounded-[var(--native-radius-small)] px-2 text-base transition-colors duration-150 [-webkit-tap-highlight-color:transparent] outline-offset-[-2px] hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent active:bg-zinc-200 dark:active:bg-zinc-800"
                >
                  <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-[var(--native-radius-medium)] bg-accent/10 text-accent">{action.icon}</span>
                  <span className="flex-1">{action.label}</span>
                  {!!action.count?.value && (
                    <span className="rounded-[var(--native-radius-sheet)] bg-accent px-2 py-0.5 text-xs font-medium text-[var(--on-accent)]">
                      {action.count.value}<span className="sr-only"> {action.count.label}</span>
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
      </Sheet>
    </>
  );
}
