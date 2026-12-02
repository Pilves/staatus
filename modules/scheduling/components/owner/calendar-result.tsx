'use client';

import { useEffect, useState } from 'react';

/**
 * The OAuth or disconnect result from `?calendar=`. A success is shown once:
 * the parameter leaves the URL, so a reload or Back does not repeat it, while
 * this view keeps the message through the pending-calendar auto-refreshes. A
 * failure stays in the URL until the owner acts on it.
 */
export function CalendarResult({ message, once, className }: { message?: string; once: boolean; className?: string }) {
  const [kept] = useState(once ? message : undefined);
  useEffect(() => {
    if (!once) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('calendar');
    // Next's router follows native history calls, so its refreshes read the stripped URL.
    window.history.replaceState(null, '', url);
  }, [once]);
  const text = kept ?? message;
  return text ? <p role="status" className={className}>{text}</p> : null;
}
