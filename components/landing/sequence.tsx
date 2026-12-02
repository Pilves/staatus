'use client';

import { createElement, useEffect, useRef, type ReactNode } from 'react';

// Items that arrive as a set (chat messages, a notification after a card)
// land one after another once the group scrolls into view, so the reader
// sees them happen rather than finds them there. Each child gets `--i` for
// its place in the order; globals.css turns that into a delay. Reduced
// motion shows the set in place.
export function Sequence({ as = 'div', children, className }: { as?: 'div' | 'ol'; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Keep the messages readable before hydration and when JavaScript is off.
    el.classList.add('landing-sequence');
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        el.dataset.in = '';
        observer.disconnect();
      },
      { threshold: 0.25 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.classList.remove('landing-sequence');
      delete el.dataset.in;
    };
  }, []);

  return createElement(as, { ref, className }, children);
}
