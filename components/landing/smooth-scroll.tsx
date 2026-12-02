'use client';

import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { useEffect } from 'react';

// Eased wheel scrolling for the landing page only; the app keeps native
// scrolling for its nested grids and keyboard navigation. Lenis's own
// reduced-motion option only covers programmatic scrolls, not the wheel.
export function SmoothScroll() {
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const lenis = new Lenis({ autoRaf: true });
    return () => lenis.destroy();
  }, []);
  return null;
}
