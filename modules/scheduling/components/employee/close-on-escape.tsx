'use client';

import { useEffect } from 'react';

/**
 * Escape closes an open `<details name>` menu and puts focus back on its
 * trigger. The menus stay native disclosures, which open, close on a tap
 * outside and work without script; this adds only the key the browser does
 * not give a disclosure.
 */
export function CloseOnEscape({ name }: { name: string }) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const open = document.querySelector<HTMLDetailsElement>(`details[name="${CSS.escape(name)}"][open]`);
      if (!open) return;
      open.open = false;
      open.querySelector('summary')?.focus();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [name]);
  return null;
}
