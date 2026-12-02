'use client';

import { useEffect } from 'react';

/** A continuation link should move keyboard focus as well as the viewport. */
export function SetupFocus() {
  useEffect(() => {
    function focusStep() {
      if (!/^#setup-(locations|roles|people|staffing|period)$/.test(window.location.hash)) return;
      const heading = document.getElementById(window.location.hash.slice(1));
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'start' });
    }
    focusStep();
    window.addEventListener('hashchange', focusStep);
    return () => window.removeEventListener('hashchange', focusStep);
  }, []);
  return null;
}
