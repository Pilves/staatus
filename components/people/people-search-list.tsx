'use client';

import { Fragment, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { searchMatches, searchWords } from '@/lib/people/people-filter';

/**
 * The People rows narrowed by `?q=` in the browser. The server
 * sends every row the other filters leave, each with the text the search looks
 * through, so a keystroke in the search asks it for nothing.
 */
export function PeopleSearchList({ label, rows, empty, noMatches }: {
  label: string;
  rows: { id: string; text: string | null; row: ReactNode }[];
  /** Said when no row is left and nothing is searched for. */
  empty: string;
  noMatches: string;
}) {
  const q = useSearchParams().get('q') ?? '';
  const words = searchWords(q);
  const shown = rows.filter((row) => searchMatches(row.text, words));
  if (shown.length === 0) return <p className="mt-6 text-base leading-7 text-zinc-600 dark:text-zinc-400">{q ? noMatches : empty}</p>;
  return (
    <ul aria-label={label} className="mt-6 divide-y divide-zinc-300 dark:divide-zinc-700">
      {shown.map((row) => <Fragment key={row.id}>{row.row}</Fragment>)}
    </ul>
  );
}
