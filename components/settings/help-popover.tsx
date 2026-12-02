'use client';

import { useId, useRef } from 'react';
import { Info } from '@phosphor-icons/react';
import { icon } from '@/components/icon';

/** Supplemental help works with touch, keyboard and pointer through a native popover. */
export function HelpPopover({ label, children }: { label: string; children: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={button} type="button" popoverTarget={id} aria-label={label}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:text-zinc-400">
      <Info size={18} {...icon} />
    </button>
    <div id={id} popover="auto" role="note" aria-label={label}
      onBeforeToggle={(event) => {
        if (event.newState !== 'open' || !button.current) return;
        const rect = button.current.getBoundingClientRect();
        const el = event.currentTarget;
        el.style.left = `${Math.max(16, Math.min(rect.left, window.innerWidth - 336))}px`;
        const above = rect.bottom > window.innerHeight / 2;
        el.style.top = above ? 'auto' : `${rect.bottom + 4}px`;
        el.style.bottom = above ? `${window.innerHeight - rect.top + 4}px` : 'auto';
      }}
      className="fixed m-0 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-zinc-300 bg-zinc-50 p-4 text-sm leading-6 text-zinc-950 shadow-lg dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50">
      {children}
    </div>
  </>;
}
