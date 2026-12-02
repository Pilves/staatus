'use client';

import { useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CaretDown } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { calendarHref, coverageVenueCookie, type CalendarView } from '@/modules/scheduling/server/coverage-view';

type Props = {
  locations: { id: string; name: string }[];
  venues: string[] | null;
  view: CalendarView;
  date: string;
  label: string;
  allLabel: string;
  home?: boolean;
};

function remember(value: string) {
  document.cookie = `${coverageVenueCookie}=${encodeURIComponent(value)}; Path=/manager; Max-Age=31536000; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
}

/** Only the picker is interactive; the calendar and its date links remain server rendered. */
export function VenueSelector({ locations, venues, view, date, label, allLabel, home = false }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const value = venues === null ? 'all' : venues.join(',');
  // Also remember validated deep links and browser back/forward navigation.
  useEffect(() => { remember(value); }, [value]);
  const name = venues === null ? allLabel : locations.filter((l) => venues.includes(l.id)).map((l) => l.name).join(', ');
  if (locations.length === 1) return <span className="min-w-0 break-words text-sm font-medium text-zinc-600 dark:text-zinc-400">{locations[0].name}</span>;

  function select(next: string) {
    if (pending || next === value) return;
    remember(next);
    startTransition(() => router.push(calendarHref({ view, date, venues: next === 'all' ? null : [next], home }), { scroll: false }));
  }

  return (
    <div className={`min-w-0 max-w-full ${pending ? 'opacity-60' : ''}`} aria-busy={pending}>
      <Menu
        label={`${label}: ${name}`}
        trigger={<><span className="min-w-0 truncate">{name}</span><CaretDown size={14} {...icon} className="shrink-0 text-zinc-500 dark:text-zinc-400" /></>}
        triggerClassName="inline-flex min-h-11 max-w-full touch-manipulation items-center gap-2 rounded-md border border-zinc-200 px-3 text-sm font-medium hover:border-zinc-400 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:border-zinc-800 dark:hover:border-zinc-600 dark:hover:bg-zinc-900"
        items={[
          ...locations.map((location) => ({ label: location.name, current: venues?.includes(location.id) ?? false, onSelect: () => select(location.id) })),
          { label: allLabel, current: venues === null, groupStart: true, onSelect: () => select('all') },
        ]}
      />
    </div>
  );
}
