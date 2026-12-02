'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * People holds the roster (as a list, or as a table to edit in place), what people are scheduled as (roles and, with Scheduling, certifications) and their data-erasure requests.
 * Drawn once by the People layout, so switching tabs swaps only the content; a client leaf for `usePathname`, since a layout does not re-render between its pages.
 */
export function PeopleTabs({ label, items, current }: { label: string; items: { href: string; label: string }[]; /** The active href when tabs differ by query, not path (Payroll). */ current?: string }) {
  const path = usePathname();
  const pathname = current ?? path;
  return (
    <nav aria-label={label} className="mt-4 border-b border-zinc-300 dark:border-zinc-700">
      <ul className="-mb-px flex flex-wrap gap-x-6">
        {items.map((tab) => <li key={tab.href}>
          <Link href={tab.href} aria-current={pathname === tab.href ? 'page' : undefined}
            className={`inline-flex min-h-11 touch-manipulation items-center rounded-t-md border-b-2 px-2 -mx-2 text-sm transition-colors duration-150 [-webkit-tap-highlight-color:transparent] active:bg-zinc-200 dark:active:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${pathname === tab.href ? 'border-accent font-medium' : 'border-transparent text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-50'}`}>
            {tab.label}
          </Link>
        </li>)}
      </ul>
    </nav>
  );
}
