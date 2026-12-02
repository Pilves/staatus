'use client';

import { useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { BusinessListItem } from '@/lib/admin/businesses';

export function BusinessDirectory({ businesses }: { businesses: BusinessListItem[] }) {
  const t = useTranslations('AdminBusinesses');
  const id = useId();
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return businesses;
    return businesses.filter((business) => business.name.toLowerCase().includes(q) || business.subdomain.toLowerCase().includes(q));
  }, [businesses, query]);

  return (
    <>
      <div className="mt-5 max-w-sm">
        <label htmlFor={`${id}-filter`} className="sr-only">{t('filterLabel')}</label>
        <input
          id={`${id}-filter`}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('filterPlaceholder')}
          className="min-h-12 w-full rounded-md border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50"
        />
      </div>
      {filtered.length === 0 ? (
        <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('filterEmpty')}</p>
      ) : (
        // Stacked rows: three columns cannot hold an Estonian header or a long
        // subdomain at phone width, and each row still reads name → subdomain → status.
        <ul className="mt-5 divide-y divide-zinc-300 text-sm dark:divide-zinc-700">
          {filtered.map((business) => (
            <li key={business.id} className="grid gap-x-4 gap-y-1 py-3 sm:grid-cols-[2fr_1fr_1.5fr] sm:items-start">
              <Link href={`/admin/businesses/${business.id}`} className="inline-flex min-h-11 w-fit min-w-11 touch-manipulation items-center rounded-md font-medium underline decoration-accent underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{business.name}</Link>
              <p className="[overflow-wrap:anywhere] sm:py-3"><span className="sr-only">{t('subdomain')}: </span>{business.subdomain}</p>
              <p className="text-zinc-600 sm:py-3 dark:text-zinc-400">
                <span className="sr-only">{t('status')}: </span>
                {t(business.hasOwner ? 'statusOwnerAssigned' : 'statusNoOwner')} · {t('statusModules', { count: business.modulesEnabled })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
