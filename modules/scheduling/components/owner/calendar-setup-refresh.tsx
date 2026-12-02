'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** Show the worker's result without making the owner reload Setup. */
export function CalendarSetupRefresh({ pending, label }: { pending: boolean; label: string }) {
  const router = useRouter();
  useEffect(() => {
    if (!pending) return;
    let attempts = 0;
    const timer = setInterval(() => {
      router.refresh();
      if (++attempts === 20) clearInterval(timer);
    }, 3000);
    return () => clearInterval(timer);
  }, [pending, router]);
  return pending ? <button type="button" onClick={() => router.refresh()} className="mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-4">{label}</button> : null;
}
