'use client';

import { useDelayedPending } from '@/components/kit/use-delayed-pending';

/** Mount only during a request: keep the action label for fast responses. */
export function DelayedLabel({ normal, pending }: { normal: string; pending: string }) {
  return useDelayedPending(true) ? pending : normal;
}
