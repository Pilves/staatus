'use client';

import { useEffect } from 'react';
import { holdInstallOffer } from '@/lib/pwa/install';

// At module load, before hydration: the browser's one install offer comes early.
holdInstallOffer();

/**
 * Registers public/sw.js. The platform layout renders this on tenant hosts
 * only. Production builds only: dev chunks are not content-hashed, so caching
 * them would serve stale code while editing.
 */
export function RegisterServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }, []);
  return null;
}
