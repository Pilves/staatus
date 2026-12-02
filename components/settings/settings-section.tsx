'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * One Settings section. The page renders the sections together and the nav
 * switches between them in the browser like tabs: this one shows
 * while the URL's `section` names it, or with none, while it is the one the
 * server opened. A hidden section stays mounted, so an unsaved edit survives
 * a switch, and a switch moves focus to the section's heading so a screen
 * reader announces it.
 */
export function SettingsSection({ value, initial, children }: { value: string; initial: string; children: ReactNode }) {
  const shown = (useSearchParams().get('section') ?? initial) === value;
  const box = useRef<HTMLDivElement>(null);
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current) {
      const heading = box.current?.querySelector('h2');
      heading?.setAttribute('tabindex', '-1');
      heading?.focus();
    }
    wasShown.current = shown;
  }, [shown]);
  return <div ref={box} hidden={!shown}>{children}</div>;
}
