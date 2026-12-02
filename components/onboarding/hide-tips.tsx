'use client';

import { useEffect, useRef } from 'react';
import { hideTips } from '@/lib/onboarding/hide-tips';

/**
 * The one client leaf of onboarding: the form posts the server action directly
 * (so it works before hydration), and only moves focus. Once the cookie is set
 * the page re-renders without the tip, this button unmounts, and focus would
 * fall to <body>; it goes to the page's <h1> instead.
 */
export function HideTips({ label }: { label: string }) {
  const used = useRef(false);
  useEffect(() => () => {
    if (!used.current) return;
    const heading = document.querySelector<HTMLElement>('main h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  }, []);

  return (
    <form action={hideTips} onSubmit={() => { used.current = true; }} className="flex justify-end">
      <button
        type="submit"
        className="inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent sm:-mt-2.5"
      >
        {label}
      </button>
    </form>
  );
}
