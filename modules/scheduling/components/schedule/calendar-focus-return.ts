'use client';

import { useEffect, useRef, type RefObject } from 'react';
import type { CalendarData } from '../../server/calendar-read';

// The caller writes `returnFocus` and `returnCell` directly, so it owns them. They are
// `...Ref` here because react-hooks/immutability allows a write through a hook argument
// only under a ref-like name.
export function useFocusReturn({ returnFocus: returnFocusRef, returnCell: returnCellRef, data, currentFocusScope, focusCurrent }: {
  returnFocus: RefObject<HTMLElement | null>;
  returnCell: RefObject<HTMLTableCellElement | null>;
  data: CalendarData;
  currentFocusScope: string;
  focusCurrent: () => void;
}) {
  const focusAfterRefresh = useRef(false);
  const focusData = useRef(data);
  const focusIntent = useRef(0);
  const restoringFocus = useRef(false);
  useEffect(() => {
    // A late refresh must not undo a newer keyboard, pointer or assistive
    // focus choice. Our own immediate restoration keeps its refresh fallback.
    const cancel = () => { focusAfterRefresh.current = false; focusIntent.current++; };
    const moved = () => { if (!restoringFocus.current) cancel(); };
    window.addEventListener('focusin', moved, true);
    window.addEventListener('keydown', cancel, true);
    window.addEventListener('pointerdown', cancel, true);
    return () => { window.removeEventListener('focusin', moved, true); window.removeEventListener('keydown', cancel, true); window.removeEventListener('pointerdown', cancel, true); };
  }, []);
  const focusScope = useRef('');
  function mayRestoreFocus() {
    if (document.querySelector('dialog[open], [aria-modal="true"]')) return false;
    const active = document.activeElement;
    return active === document.body || active === returnFocusRef.current || !!returnCellRef.current?.contains(active);
  }
  function restoreFocus() {
    if (!mayRestoreFocus()) return;
    const original = returnFocusRef.current;
    const target = original?.isConnected && !original.matches(':disabled') ? original
      : returnCellRef.current?.isConnected ? returnCellRef.current.querySelector<HTMLButtonElement>('button:not(:disabled)') : null;
    restoringFocus.current = true;
    try {
      if (target) target.focus();
      else focusCurrent();
    } finally {
      restoringFocus.current = false;
    }
  }
  useEffect(() => {
    if (!focusAfterRefresh.current || focusData.current === data) return;
    focusAfterRefresh.current = false;
    if (focusScope.current === currentFocusScope) restoreFocus();
  });
  function restoreSoon() {
    const intent = focusIntent.current;
    requestAnimationFrame(() => { if (intent === focusIntent.current) restoreFocus(); });
  }
  // A plain function on purpose: `data` stays the render that started the write, even after its awaits.
  function restoreAfterRefresh() {
    focusAfterRefresh.current = true;
    focusData.current = data;
    focusScope.current = currentFocusScope;
  }
  function captureFocus() {
    returnFocusRef.current = document.activeElement as HTMLElement;
    returnCellRef.current = returnFocusRef.current.closest('td');
  }
  function cancelRestore() {
    focusAfterRefresh.current = false;
  }
  return { restoreFocus, restoreSoon, restoreAfterRefresh, captureFocus, cancelRestore };
}
