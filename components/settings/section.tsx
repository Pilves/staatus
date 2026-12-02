import type { ReactNode } from 'react';
import { HelpPopover } from './help-popover';

export const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
export const mutedClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';

/** A titled settings block: Settings sections and the People › Roles page share it. */
export function Block({ id, title, description, help, action, children }: { id: string; title: string; description?: string; help?: { label: string; text: string }; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-1"><h2 id={id} className="text-xl font-medium">{title}</h2>{help && <HelpPopover label={help.label}>{help.text}</HelpPopover>}</div>
        {action}
      </div>
      {description && <p className={`mt-2 max-w-prose ${mutedClass}`}>{description}</p>}
      <div className="mt-6">{children}</div>
    </section>
  );
}

/** One item in a block's list: its name, a line of facts (a div: a role's members sit in a details, which a p cannot hold and would close early), and its actions (Edit, the row menu, its panel). */
export function Row({ name, facts, children }: { name: string; facts: ReactNode; children?: ReactNode }) {
  return (
    <li className="grid gap-2 border-b border-zinc-200 py-4 last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center dark:border-zinc-800">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="text-base font-medium leading-7">{name}</p>
        {facts && <div className={mutedClass}>{facts}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </li>
  );
}
