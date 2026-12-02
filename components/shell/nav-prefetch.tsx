'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
// Not re-exported publicly; `FULL` is what `<Link prefetch>` asks for.
import { PrefetchKind } from 'next/dist/client/components/router-reducer/router-reducer-types';

// How long the router keeps a page (`staleTimes` in next.config.ts): warming it again sooner adds a render, not freshness.
const WINDOW_MS = 30_000;
// When this tab last rendered or warmed each page; module memory, so it outlives navigations.
const warmedAt = new Map<string, number>();

/**
 * Loads the other pages of this nav into the router cache once the current
 * one is idle, whole rather than up to their loading boundary, so a click on
 * the nav renders from memory. Each is a server render, so this
 * waits for an idle, visible tab, stays off on Data Saver and 2G, leaves out
 * what the phone layout does not show, and warms a page at most once per
 * window; a save that emptied the cache does not trigger it.
 */
export function NavPrefetch({ hrefs, desktopOnly = [] }: { hrefs: string[]; desktopOnly?: string[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const list = hrefs.join(' ');
  const desktop = desktopOnly.join(' ');
  useEffect(() => {
    // The page just shown is in the cache for the same window.
    warmedAt.set(pathname, Date.now());
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType ?? '')) return;
    let live = true;
    const warm = () => {
      if (!live || document.visibilityState !== 'visible') return;
      const skip = matchMedia('(width < 40rem)').matches ? desktop.split(' ') : [];
      for (const href of list.split(' ')) {
        if (href === pathname || skip.includes(href) || Date.now() - (warmedAt.get(href) ?? 0) < WINDOW_MS) continue;
        warmedAt.set(href, Date.now());
        router.prefetch(href, { kind: PrefetchKind.FULL });
      }
    };
    // Safari has no requestIdleCallback: a second after the page settles stands in.
    const idle = () => { if (typeof requestIdleCallback === 'function') requestIdleCallback(warm); else setTimeout(warm, 1_000); };
    const shown = () => { if (document.visibilityState === 'visible') idle(); };
    document.addEventListener('visibilitychange', shown);
    idle();
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', shown);
    };
  }, [list, desktop, pathname, router]);
  return null;
}
