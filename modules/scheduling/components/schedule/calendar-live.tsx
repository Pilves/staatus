'use client';

import { startTransition, useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** Often enough to show another manager's change while it matters, cheap enough to leave open all day. */
const interval = 20_000;

/**
 * Keeps an open Schedule current without a reload. It compares the
 * revision the page was rendered with against the server's on mount and while
 * the tab is visible, and refreshes in a transition, so the grid on screen stays until the
 * new one is ready and its scroll, selection and focus are kept. The viewer's own
 * saves refresh the page themselves, which also renders the new revision, so
 * they never cause a second refresh here.
 */
export function CalendarLive({ venue, date, view, revision }: { venue: string; date: string; view: string; revision: string }) {
  const router = useRouter();
  useEffect(() => {
    let stopped = false, checking = false, dragging = false, waiting = 0;
    // An open dialog, panel, menu or picker holds unsaved input or its own copy of
    // a shift, and a drag holds a tile: the refresh waits until they are done.
    const engaged = () => {
      if (dragging) return true;
      try { return !!document.querySelector('dialog[open], [aria-modal="true"], :popover-open'); }
      catch { return !!document.querySelector('dialog[open], [aria-modal="true"]'); }
    };
    const refresh = () => {
      waiting = 0;
      if (stopped) return;
      if (engaged()) { waiting = window.setTimeout(refresh, 1000); return; }
      startTransition(() => router.refresh());
    };
    const check = async () => {
      if (stopped || checking || waiting || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        const response = await fetch(`/api/owner/calendar/revision?${new URLSearchParams({ venue, date, view })}`, { cache: 'no-store' });
        const body = await response.json() as { revision?: string };
        if (response.ok && body.revision && body.revision !== revision) refresh();
      } catch {
        // Offline or a failed read: the next check asks again.
      } finally {
        checking = false;
      }
    };
    const drag = (event: Event) => { dragging = event.type === 'dragstart'; };
    const back = () => void check();
    const timer = window.setInterval(back, interval);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    document.addEventListener('dragstart', drag, true);
    document.addEventListener('dragend', drag, true);
    // Captured, so a handler that stops the event cannot hide it; a drop also ends a
    // drag whose tile a refresh removed before its dragend.
    document.addEventListener('drop', drag, true);
    // At once as well: a page the router served from its cache may already be behind.
    void check();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(waiting);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      document.removeEventListener('dragstart', drag, true);
      document.removeEventListener('dragend', drag, true);
      document.removeEventListener('drop', drag, true);
    };
  }, [venue, date, view, revision, router]);
  return null;
}
