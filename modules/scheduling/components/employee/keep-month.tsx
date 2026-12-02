'use client';

import { useEffect, useRef } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';

/**
 * Inside the Grid switch's form. The grid's default month (the employee's
 * next shift's) is not in the address, so switching back to the days alone
 * would show the four weeks from today; once the switch has landed this moves
 * to `to`, the same address with that month. The action cannot redirect
 * there itself: behind the gateway that renders as Not found . Without
 * script the switch still works and shows the four weeks.
 */
export function KeepMonth({ to }: { to: string | null }) {
  const { pending } = useFormStatus();
  const router = useRouter();
  const target = useRef<string | null>(null);
  useEffect(() => {
    if (pending) target.current = to;
    else if (target.current) {
      router.replace(target.current, { scroll: false });
      target.current = null;
    }
  }, [pending, to, router]);
  return null;
}
