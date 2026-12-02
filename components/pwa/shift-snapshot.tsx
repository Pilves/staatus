'use client';

import { useEffect } from 'react';
import { clearSnapshots, deviceStorage, writeSnapshot, type ShiftSnapshot } from '@/lib/pwa/snapshot';

/** The employee home leaves its next shifts on the device for the offline page. */
export function SaveShiftSnapshot({ storageKey, snapshot }: { storageKey: string; snapshot: ShiftSnapshot }) {
  useEffect(() => {
    try {
      const storage = deviceStorage();
      if (storage) writeSnapshot(storage, storageKey, snapshot);
    } catch {
      // Full or blocked storage only costs the offline view.
    }
    navigator.serviceWorker?.controller?.postMessage('refresh-offline');
  }, [storageKey, snapshot]);
  return null;
}

/** On the login page: whoever used this device last is no longer signed in. */
export function ClearShiftSnapshot() {
  useEffect(() => clearSnapshots(), []);
  return null;
}
