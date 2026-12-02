'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Funnel } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { fieldClass, secondaryButtonClass, selectClass } from '@/components/kit/form-styles';
import { MobileSheet } from '@/components/shell/mobile-sheet';
import { peopleStatuses } from '@/lib/people/people-filter';

/**
 * Search and filters for the People list. The URL is the filter, so a
 * filtered list can be shared and Back undoes a choice; typing replaces the
 * entry instead of stacking one per keystroke. The search narrows the rows
 * already on the page, so it writes the URL without asking the
 * server; a filter choice renders the list again. Without JavaScript it is a
 * plain GET form: Enter in the search box submits it.
 *
 * On a phone the search stays in the row and the selects move behind one
 * Filters button, into a sheet; a wider screen keeps them inline.
 */
export function PeopleFilters({ roles, locations }: {
  roles: { id: string; name: string }[];
  locations: { id: string; name: string }[];
}) {
  const t = useTranslations('OwnerEmployees');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const urlQuery = searchParams.get('q') ?? '';
  const [query, setQuery] = useState(urlQuery);
  // The URL as this box last saw it. One that changed to something other than
  // what is typed came from elsewhere (Back, "Show everyone"), so the box
  // follows it; the box's own write, trimmed, leaves the text as typed.
  const [seen, setSeen] = useState(urlQuery);
  if (urlQuery !== seen) {
    setSeen(urlQuery);
    if (urlQuery !== query.trim()) setQuery(urlQuery);
  }

  const href = (key: string, value: string) => {
    // The live URL, not this render's: a search typed a moment ago must stay
    // with a filter chosen now.
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    const search = next.toString();
    return search ? `${pathname}?${search}` : pathname;
  };
  const search = (value: string) => window.history.replaceState(null, '', href('q', value.trim()));
  const choose = (key: string, value: string) => startTransition(() => router.push(href(key, value), { scroll: false }));
  const active = ['q', 'role', 'location', 'status'].some((key) => searchParams.get(key));
  const chosen = ['role', 'location', 'status'].filter((key) => searchParams.get(key)).length;
  const clear = (
    <Link href={pathname} className="inline-flex min-h-11 w-fit touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
      {t('clearFilters')}
    </Link>
  );
  const selects = (className: string) => <>
      {roles.length > 1 && (
        <select name="role" aria-label={t('filterRole')} value={searchParams.get('role') ?? ''} onChange={(event) => choose('role', event.target.value)} className={`${selectClass} ${className}`}>
          <option value="">{t('allRoles')}</option>
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select>
      )}
      {locations.length > 1 && (
        <select name="location" aria-label={t('filterLocation')} value={searchParams.get('location') ?? ''} onChange={(event) => choose('location', event.target.value)} className={`${selectClass} ${className}`}>
          <option value="">{t('allLocations')}</option>
          {locations.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
        </select>
      )}
      <select name="status" aria-label={t('filterStatus')} value={searchParams.get('status') ?? ''} onChange={(event) => choose('status', event.target.value)} className={`${selectClass} ${className}`}>
        <option value="">{t('allStatuses')}</option>
        {Object.keys(peopleStatuses).map((status) => <option key={status} value={status}>{t(peopleStatuses[status as keyof typeof peopleStatuses])}</option>)}
      </select>
  </>;

  return (
    <form method="get" role="search" aria-busy={pending} onSubmit={(event) => { event.preventDefault(); search(query); }}
      className="mt-4 flex flex-wrap items-center gap-3">
      <input
        type="search"
        name="q"
        aria-label={t('searchLabel')}
        placeholder={t('searchPlaceholder')}
        value={query}
        onChange={(event) => { setQuery(event.target.value); search(event.target.value); }}
        className={`${fieldClass} min-w-0 flex-1 sm:flex-[2_1_16rem]`}
      />
      {/* `contents` lets the selects sit in the form's row; below 640px they are in the sheet instead. */}
      <div className="hidden sm:contents">{selects('sm:flex-[1_1_10rem]')}</div>
      {active && <span className="max-sm:hidden">{clear}</span>}
      <div className="sm:hidden">
        <MobileSheet title={t('filtersTitle')} labelled triggerClassName={`${secondaryButtonClass} inline-flex items-center gap-2`}
          trigger={<><Funnel size={18} {...icon} />{t('filters', { count: chosen })}</>}>
          {() => <div className="space-y-3">{selects('')}{active && clear}</div>}
        </MobileSheet>
      </div>
    </form>
  );
}
