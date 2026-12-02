'use client';

import Link, { useLinkStatus } from 'next/link';
import { useId, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Bell, Buildings, CalendarBlank, CalendarDots, ChartBar, ChatCircleDots, Clock, CreditCard, DeviceTablet, DownloadSimple, MapPin, PaintBrush, Plugs, SunHorizon, UserCircle, type Icon } from '@phosphor-icons/react';
import { useDelayedPending } from '@/components/kit/use-delayed-pending';
import { icon as iconProps } from '@/components/icon';

/** Announce a pending navigation immediately; dim only when the destination takes time. */
function LinkStatus({ loading }: { loading: string }) {
  const { pending } = useLinkStatus();
  const showPending = useDelayedPending(pending);
  return <span data-pending={showPending || undefined} role="status" className="sr-only">{pending ? loading : ''}</span>;
}

const icons: Record<string, Icon> = {
  business: Buildings, brand: PaintBrush, locations: MapPin, schedule: CalendarBlank,
  pay: Clock, billing: CreditCard, integrations: Plugs, display: SunHorizon,
  // The employee's own settings (/employee/preferences).
  profile: UserCircle, notifications: Bell, myschedule: CalendarDots, reports: ChartBar, kiosk: DeviceTablet, apps: ChatCircleDots, data: DownloadSimple,
};

/**
 * An item is a section of this page, or with `href` another page that belongs in the same list (Billing).
 * `glyph` names one of the icons above; `separate` sets the item apart below a rule, with `note` beneath its name.
 */
type Item = { value: string; label: string; href?: string; glyph?: string; separate?: boolean; note?: string };

export function SettingsNav({ label, loading, current, items, groups = [{ label: '', items: items ?? [] }], basePath = '/owner/setup', local = [], hideLabel = false }: {
  basePath?: string;
  /** Sections this page already holds (`SettingsSection`): they switch in the browser, without a server round trip. */
  local?: readonly string[];
  label: string;
  hideLabel?: boolean;
  /** Read out while a section is on its way. */
  loading: string;
  current: string;
  items?: Item[];
  /** In place of `items`: headed groups say what kind of setting each section holds; an empty group is left out. */
  groups?: { label: string; items: Item[] }[];
}) {
  const id = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const showPending = useDelayedPending(pending);
  const shown = groups.filter((group) => group.items.length > 0);
  const href = (item: Item) => item.href ?? `${basePath}?section=${encodeURIComponent(item.value)}`;
  const here = usePathname() === basePath;
  const section = useSearchParams().get('section');
  const active = here && section && local.includes(section) ? section : current;
  const inPage = (item: Item) => here && !item.href && local.includes(item.value);
  return <>
    <span role="status" className="sr-only md:hidden">{pending ? loading : ''}</span>
    <div className={`mb-6 md:hidden ${showPending ? 'opacity-60' : ''}`} aria-busy={pending}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'mb-2 block text-sm font-medium'}>{label}</label>
      <select id={id} value={active} onChange={(event) => {
        const item = shown.flatMap((group) => group.items).find((candidate) => candidate.value === event.target.value);
        if (item && inPage(item)) window.history.pushState(null, '', href(item));
        else if (item) startTransition(() => router.push(href(item)));
      }}
        className="min-h-11 w-full rounded-md border border-zinc-300 bg-zinc-50 px-3 text-base focus-visible:outline-2 focus-visible:outline-accent dark:border-zinc-700 dark:bg-zinc-950">
        {shown.map((group) => {
          const options = group.items.map((item) => <option key={item.value} value={item.value}>{item.note ? `${item.label} (${item.note})` : item.label}</option>);
          return group.label ? <optgroup key={group.label} label={group.label}>{options}</optgroup> : options;
        })}
      </select>
    </div>
    {/* Sticky in the page area, so a long section scrolls under it. */}
    <nav aria-label={label} className="hidden space-y-5 md:sticky md:top-4 md:block md:self-start">
      {shown.map((group, index) => {
        const heading = `${id}-group-${index}`;
        return <div key={group.label || index}>
          {group.label && <p id={heading} className="mb-1 px-3 text-xs font-medium text-zinc-600 dark:text-zinc-400">{group.label}</p>}
          <ul aria-labelledby={group.label ? heading : undefined} className="space-y-0.5">
            {group.items.map((item) => {
              const Glyph = item.glyph ? icons[item.glyph] : undefined;
              const selected = active === item.value;
              return <li key={item.value} className={item.separate ? 'mt-3 border-t border-zinc-300 pt-3 dark:border-zinc-700' : undefined}>
                <Link href={href(item)} aria-current={selected ? 'page' : undefined}
                  onNavigate={inPage(item) ? (event) => { event.preventDefault(); if (!selected) window.history.pushState(null, '', href(item)); } : undefined}
                  className={`flex min-h-11 items-center gap-3 rounded-md px-3 py-1.5 text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent has-[[data-pending]]:opacity-60 ${selected ? 'bg-zinc-200 font-medium text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50' : 'text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-zinc-50'}`}>
                  {Glyph && <Glyph size={18} className="shrink-0" {...iconProps} />}
                  <span className="min-w-0">
                    {item.label}
                    {item.note && <span className="block text-xs font-normal text-zinc-600 dark:text-zinc-400">{item.note}</span>}
                  </span>
                  <LinkStatus loading={loading} />
                </Link>
              </li>;
            })}
          </ul>
        </div>;
      })}
    </nav>
  </>;
}
