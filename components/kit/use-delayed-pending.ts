'use client';

import { useEffect, useState } from 'react';

/** Keep the action stable for fast responses while guarding a second submit immediately. */
export function useDelayedPending(pending: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const token = getComputedStyle(document.documentElement).getPropertyValue('--motion-loading-delay').trim();
    const delay = Number.parseFloat(token) * (token.endsWith('ms') ? 1 : 1000);
    const timeout = window.setTimeout(() => setVisible(true), Number.isFinite(delay) ? delay : 0);
    return () => { window.clearTimeout(timeout); setVisible(false); };
  }, [pending]);
  return pending && visible;
}
