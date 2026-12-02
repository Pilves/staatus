'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useEqualCalendarRows } from './equal-calendar-rows';

/**
 * Shows the pinned corner's month label (`data-month-label`) for the first day
 * column (`data-month`) not hidden under the pinned initials, so a grid scrolled
 * to the 20th still says which month it is.
 */
function showMonth(node: HTMLDivElement) {
  const labels = node.querySelectorAll<HTMLElement>('[data-month-label]');
  const corner = labels[0]?.closest('th');
  if (!corner) return;
  const edge = node.scrollLeft + corner.offsetWidth;
  const first = [...node.querySelectorAll<HTMLElement>('th[data-month]')]
    .find((day) => day.offsetLeft + day.offsetWidth / 2 > edge);
  if (!first) return;
  for (const label of labels) label.hidden = label.dataset.monthLabel !== first.dataset.month;
}

/**
 * The team calendar's sideways scroller. The grid remounts when the employee
 * comes back from the swap form, so the browser cannot restore how far they
 * had scrolled; this keeps it per tab, per first day (a new day starts over at
 * today). `startAtToday` begins a first visit at today's column rather than
 * the 1st, for the current month picked whole. `data-scrolled` lets the pinned initials draw their edge only once
 * the names have scrolled under them.
 */
export function TeamCalendarScroller({ storageKey, startAtToday = false, label, className, children, onNearEnd }: {
  storageKey: string;
  startAtToday?: boolean;
  label: string;
  className: string;
  children: ReactNode;
  onNearEnd?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const restoring = useRef<number | null>(null);

  useLayoutEffect(() => {
    const node = ref.current!;
    let saved: string | null = null;
    try {
      saved = sessionStorage.getItem(storageKey);
    } catch {
      // Storage blocked (private mode): start at the beginning.
    }
    restoring.current = onNearEnd && saved !== null ? Number(saved) || 0 : null;
    const today = node.querySelector<HTMLElement>('th[aria-current="date"]');
    const corner = node.querySelector<HTMLElement>('thead th');
    node.scrollLeft = saved !== null ? Number(saved) || 0
      : startAtToday && today && corner ? today.offsetLeft - corner.offsetWidth : 0;
    node.toggleAttribute('data-scrolled', node.scrollLeft > 0);
    showMonth(node);
  }, [storageKey, startAtToday]);

  useLayoutEffect(() => {
    if (!onNearEnd) return;
    const node = ref.current!;
    const saved = restoring.current;
    if (saved === null) return;
    const max = node.scrollWidth - node.clientWidth;
    if (saved > max) { node.scrollLeft = max; onNearEnd(); }
    else { node.scrollLeft = saved; restoring.current = null; }
  }, [children, onNearEnd, storageKey]);

  useEqualCalendarRows(ref, children);

  return (
    <div ref={ref} className={className} tabIndex={0} aria-label={label}
      onScroll={(event) => {
        const node = event.currentTarget;
        node.toggleAttribute('data-scrolled', node.scrollLeft > 0);
        showMonth(node);
        if (onNearEnd && node.scrollWidth - node.clientWidth - node.scrollLeft < 500) onNearEnd();
        if (restoring.current !== null) return;
        try {
          sessionStorage.setItem(storageKey, String(node.scrollLeft));
        } catch {
          // Nothing to keep; the scroll itself still works.
        }
      }}>
      {children}
    </div>
  );
}
