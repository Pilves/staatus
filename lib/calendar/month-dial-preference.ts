'use client';

import { useSyncExternalStore } from 'react';

const key = 'staatus:calendar-month-dial';
const changed = 'staatus:calendar-month-dial-changed';
function snapshot() {
  try { return window.localStorage.getItem(key) === 'true'; }
  catch { return false; }
}
function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === key || event.key === null) listener(); };
  window.addEventListener('storage', storage);
  window.addEventListener(changed, listener);
  return () => {
    window.removeEventListener('storage', storage);
    window.removeEventListener(changed, listener);
  };
}
const serverSnapshot = () => false;
export function useMonthDialPreference() {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
/** Returns false when browser storage is unavailable; never pretend it saved. */
export function setMonthDialPreference(enabled: boolean) {
  try {
    window.localStorage.setItem(key, String(enabled));
    window.dispatchEvent(new Event(changed));
    return true;
  } catch { return false; }
}
