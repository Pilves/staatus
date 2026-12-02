/**
 * The form classes, kept out of `form-kit.ts` because that module is
 * `'use client'` and a server component may not dot into one: every export of
 * a client module is a client reference, string constants included. Server
 * pages that render a plain GET form — the attendance filters — import them
 * from here, client forms keep importing them from `form-kit.ts`, which
 * re-exports this file, so there is still one definition of each.
 */

export const fieldClass = 'min-h-11 w-full rounded-md border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50';
export const labelClass = 'block text-sm font-medium';
export const helpClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';
export const buttonClass = 'min-h-11 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-2 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto';
export const selectClass = 'min-h-11 w-full rounded-md border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50';
export const secondaryButtonClass = 'min-h-11 touch-manipulation select-none rounded-md border border-zinc-500 px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-60';
export const checkboxLabelClass = 'flex min-h-11 w-fit cursor-pointer touch-manipulation items-center gap-3 text-base';
export const checkboxClass = 'size-5 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-60';
