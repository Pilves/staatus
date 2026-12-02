'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Marks the list read once it is actually on screen (§3.7 "marked `read_at` on
 * view"). The smallest possible client leaf: the page itself stays a server
 * component, and the write is a POST rather than a side effect of rendering,
 * so a router prefetch of this route never clears the badge. The owner and
 * manager bell renders it only while its panel is open and names the rows it
 * showed (`ids`), posting to its own route.
 */
export function MarkRead({ unread, ids, path = '/api/employee/notifications/read' }: { unread: number; ids?: string[]; path?: string }) {
  const router = useRouter();
  // A string, so a render with the same rows does not post again.
  const body = ids && JSON.stringify({ ids });

  useEffect(() => {
    if (unread === 0) return;
    let live = true;
    void fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: body ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
      body,
    })
      // The bell's panel may close before this answers (a link in it, Escape);
      // the header it leaves behind still shows the old badge, so it refreshes anyway.
      .then((response) => { if ((live || body) && response.ok) router.refresh(); })
      .catch(() => {});
    return () => { live = false; };
  }, [unread, router, path, body]);

  return null;
}
