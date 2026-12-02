'use client';

import { useEffect, useState } from 'react';
import { motionMilliseconds } from './motion-duration';

/** Keep the operation guarded immediately; only its visible loading label waits. */
export function useDelayedFeedback(active: boolean) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const token = getComputedStyle(document.documentElement).getPropertyValue('--motion-loading-delay');
    const timer = window.setTimeout(() => setShown(true), motionMilliseconds(token, 150));
    return () => window.clearTimeout(timer);
  }, [active]);
  return active && shown;
}
