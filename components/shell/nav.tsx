'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { NavPrefetch } from './nav-prefetch';

export type NavItem = {
  href: string;
  label: string;
  /** Other path prefixes this item stands for; `href` itself matches exactly when `exact`. */
  also?: readonly string[];
  exact?: boolean;
  /** A destination offered in the phone action menu instead of crowding the bar. */
  desktopOnly?: boolean;
  /** Drawn above the label in the bottom bar, beside it from 640 px. */
  icon?: ReactNode;
  /** An unread count; `label` is what a screen reader hears with it. */
  badge?: { value: number; label: string };
  /** A page of the other interface (My shifts, Schedule from the portal): not warmed in the background. */
  otherInterface?: boolean;
};

/** A page that is not in memory yet keeps the old one up, so the item it is on its way to dims instead. */
function Pending() {
  const { pending } = useLinkStatus();
  const t = useTranslations('Shell');
  return pending ? <span data-pending role="status" className="sr-only">{t('loading')}</span> : null;
}

/**
 * The shell's destinations. A client leaf for `usePathname`: a layout does not
 * re-render between its pages, so the current item has to be read in the
 * browser. The top nav scrolls sideways when it outgrows a phone; the current
 * item is brought into view and a faded edge says there is more that way.
 */
export function ShellNav({ label, items, bottomBar = false, action }: {
  label: string;
  items: NavItem[];
  bottomBar?: boolean;
  /** A control placed in the middle of the items, e.g. the portal's "+". */
  action?: ReactNode;
}) {
  const pathname = usePathname();
  const list = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState({ start: false, end: false });
  const measure = () => {
    const el = list.current;
    if (el) setMore({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };
  useEffect(() => {
    const el = list.current;
    if (bottomBar || !el) return;
    const current = el.querySelector('[aria-current="page"]');
    if (current) {
      const item = current.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      el.scrollLeft += item.left + item.width / 2 - (box.left + box.width / 2);
    }
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [bottomBar, pathname]);
  const phoneItems = items.filter(item => !item.desktopOnly);
  const middle = phoneItems[Math.ceil(phoneItems.length / 2)];
  const isCurrent = (item: NavItem) => [item.href, ...(item.also ?? [])].some((path) =>
    (item.exact && path === item.href ? pathname === path : pathname === path || pathname.startsWith(`${path}/`)));

  return (
    <nav
      aria-label={label}
      className={bottomBar
        ? 'max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-10 max-sm:border-t max-sm:border-zinc-300 max-sm:bg-zinc-50 max-sm:pb-[env(safe-area-inset-bottom)] max-sm:dark:border-zinc-700 max-sm:dark:bg-zinc-950'
        : undefined}
    >
      <NavPrefetch hrefs={items.filter((item) => !item.otherInterface).map((item) => item.href)} desktopOnly={items.filter((item) => item.desktopOnly).map((item) => item.href)} />
      <ul
        ref={bottomBar ? undefined : list}
        onScroll={bottomBar ? undefined : measure}
        data-more-start={more.start || undefined}
        data-more-end={more.end || undefined}
        className={bottomBar
          ? 'flex max-sm:justify-around sm:gap-x-5'
          : 'flex gap-x-5 max-sm:gap-x-3 overflow-x-auto whitespace-nowrap [--fade-end:0px] [--fade-start:0px] scroll-px-10 -mx-2 px-2 data-more-end:[--fade-end:2.5rem] data-more-end:[mask-image:var(--fade)] data-more-start:[--fade-start:2.5rem] data-more-start:[mask-image:var(--fade)] [--fade:linear-gradient(to_right,transparent,#000_var(--fade-start),#000_calc(100%-var(--fade-end)),transparent)]'}
      >
        {items.map((item) => {
          const current = isCurrent(item);
          return [
            action && item === middle && <li key="action" className={bottomBar ? 'max-sm:flex-1 sm:order-last sm:ml-auto' : undefined}>{action}</li>,
            <li key={item.href} className={`${bottomBar ? 'max-sm:flex-1' : ''} ${item.desktopOnly ? 'max-sm:hidden' : ''}`}>
              <Link
                href={item.href}
                aria-current={current ? 'page' : undefined}
                // A tap paints the item for the moment before the page answers (§4.7: 150 ms).
                className={`inline-flex min-h-11 touch-manipulation items-center gap-1.5 rounded-md px-2 -mx-2 text-sm whitespace-nowrap underline-offset-4 transition-colors duration-150 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:bg-zinc-200 has-[[data-pending]]:opacity-60 dark:active:bg-zinc-800 ${bottomBar ? 'max-sm:mx-0 max-sm:min-h-14 max-sm:w-full max-sm:flex-col max-sm:justify-center max-sm:gap-0.5 max-sm:text-xs max-sm:focus-visible:outline-offset-[-2px]' : ''} ${current ? 'font-medium underline decoration-accent decoration-2 max-sm:text-accent' : 'text-zinc-600 hover:underline dark:text-zinc-400'}`}
              >
                {item.icon && <span className="relative inline-flex">
                  {item.icon}
                  {!!item.badge?.value && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-accent px-1 text-center text-[0.625rem] leading-4 font-medium text-[var(--on-accent)] no-underline">
                      {item.badge.value}<span className="sr-only"> {item.badge.label}</span>
                    </span>
                  )}
                </span>}
                {item.label}
                <Pending />
              </Link>
            </li>,
          ];
        })}
      </ul>
    </nav>
  );
}
