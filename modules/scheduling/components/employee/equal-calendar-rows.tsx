'use client';

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

/** Match calendar rows to the tallest content without clipping long labels. */
export function useEqualCalendarRows(ref: RefObject<HTMLDivElement | null>, children: ReactNode) {
  useLayoutEffect(() => {
    const node = ref.current!;
    let frame = 0;
    let width = node.clientWidth;
    let disposed = false;
    const measure = () => {
      const rows = [...node.querySelectorAll<HTMLTableRowElement>('tr[data-team-person], tr[data-calendar-week]')];
      rows.forEach(row => { row.style.height = ''; });
      const height = Math.max(52, ...rows.map(row => row.getBoundingClientRect().height));
      rows.forEach(row => { row.style.height = `${height}px`; });
    };
    const schedule = () => { if (!disposed) { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); } };
    const observer = new ResizeObserver(() => {
      if (node.clientWidth !== width) { width = node.clientWidth; schedule(); }
    });
    observer.observe(node);
    schedule();
    void document.fonts.ready.then(schedule);
    return () => { disposed = true; observer.disconnect(); cancelAnimationFrame(frame); };
  }, [ref, children]);
}

export function EqualCalendarRows({ children, className }: { children: ReactNode; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEqualCalendarRows(ref, children);
  return <div ref={ref} className={className}>{children}</div>;
}
