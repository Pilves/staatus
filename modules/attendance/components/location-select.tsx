'use client';

import { useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { selectClass } from '@/components/kit/form-styles';

/**
 * The location filter without an Apply button: a choice is
 * a navigation, so the URL stays the filter and Back undoes it. Rendered only
 * when the business has more than one location.
 */
export function LocationSelect({ label, all, locations, value }: {
  label: string;
  all: string;
  locations: { id: string; name: string }[];
  value: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  return (
    <select
      aria-label={label}
      aria-busy={pending}
      value={value}
      onChange={(event) => {
        if (pending) return;
        const next = new URLSearchParams(searchParams);
        if (event.target.value) next.set('locationId', event.target.value);
        else next.delete('locationId');
        next.delete('row');
        startTransition(() => router.push(`${pathname}?${next}`, { scroll: false }));
      }}
      className={`${selectClass} ${pending ? 'opacity-60' : ''}`}
    >
      <option value="">{all}</option>
      {locations.map((place) => <option key={place.id} value={place.id}>{place.name}</option>)}
    </select>
  );
}
