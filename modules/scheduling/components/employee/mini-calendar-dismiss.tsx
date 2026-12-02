'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** Keep only the day being interacted with open; Escape returns to its summary. */
export function MiniCalendarDismiss({ children, rangeKey }: { children: ReactNode; rangeKey: string }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      root.current?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(day => {
        if (!day.contains(event.target as Node)) day.open = false;
      });
    };
    const keyboard = (event: KeyboardEvent) => {
      const days = [...(root.current?.querySelectorAll<HTMLElement>('details > summary') ?? [])];
      if (event.key === 'Escape') {
        root.current?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(day => {
          const hadFocus = day.contains(document.activeElement);
          day.open = false;
          if (hadFocus) day.querySelector<HTMLElement>('summary')?.focus();
        });
        return;
      }
      const index = days.indexOf(event.target as HTMLElement);
      if (index < 0) return;
      const offset: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      const target = event.key in offset ? index + offset[event.key] : event.key === 'Home' ? index - index % 7 : event.key === 'End' ? index - index % 7 + 6 : -1;
      if (target < 0 || target >= days.length) return;
      event.preventDefault();
      root.current?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(day => { day.open = false; });
      days.forEach((day, i) => { day.tabIndex = i === target ? 0 : -1; });
      days[target].focus();
    };
    const focus = (event: FocusEvent) => {
      const days = [...(root.current?.querySelectorAll<HTMLElement>('details > summary') ?? [])];
      if (!days.includes(event.target as HTMLElement)) return;
      days.forEach(day => { day.tabIndex = day === event.target ? 0 : -1; });
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', keyboard);
    document.addEventListener('focusin', focus);
    const days = [...(root.current?.querySelectorAll<HTMLElement>('details > summary') ?? [])];
    const active = days.indexOf(document.activeElement as HTMLElement);
    days.forEach((day, i) => { day.tabIndex = i === Math.max(0, active) ? 0 : -1; });
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', keyboard); document.removeEventListener('focusin', focus); days.forEach(day => { day.removeAttribute('tabindex'); }); };
  }, [rangeKey]);
  return <div ref={root}>{children}</div>;
}
