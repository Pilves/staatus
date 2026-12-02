'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ScheduleView } from '@/modules/scheduling/server/schedule-view';
import { scheduleHref } from '@/modules/scheduling/server/schedule-view';

/** Native picker; its GET form works before the navigation leaf hydrates. */
export function DateJump({ path, view, date, min, max, label, go, trigger }: {
  path: string; view: ScheduleView; date: string; min: string; max: string; label: string; go: string; trigger: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <details className={`relative ${pending ? 'opacity-60' : ''}`} aria-busy={pending}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-md border border-zinc-500 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{trigger}</summary>
      <form action={path} className="absolute left-0 top-full z-30 mt-1 w-48 rounded-md border border-zinc-500 bg-zinc-50 p-3 dark:bg-zinc-950" onSubmit={(event) => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get('date');
        if (typeof value === 'string' && value) {
          startTransition(() => router.push(scheduleHref(path, view, value), { scroll: false }));
          const disclosure = event.currentTarget.closest('details');
          disclosure?.removeAttribute('open');
          disclosure?.querySelector('summary')?.focus();
        }
      }}>
        <input type="hidden" name="view" value={view} />
        <label className="sr-only" htmlFor="schedule-date">{label}</label>
        <input id="schedule-date" name="date" type="date" key={date} defaultValue={date} min={min} max={max}
          className="min-h-11 w-full min-w-0 rounded-md border border-zinc-500 bg-transparent px-2 text-base tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          onChange={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) event.currentTarget.form?.requestSubmit(); }} />
        <noscript><button type="submit">{go}</button></noscript>
      </form>
    </details>
  );
}
