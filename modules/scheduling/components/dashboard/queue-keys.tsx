'use client';

import type { KeyboardEvent, ReactNode } from 'react';

/**
 * a/d activate the focused row's Approve/Decline button
 * (the project documentation §3.9 pending queue, P1
 * "no keyboard path"). Tab already reaches every button — this only speeds up
 * the click once focus is on a row. A manager's queue is realistically a
 * handful of requests (product brief), so this is the lightweight fix; a
 * roving-tabindex j/k model or a batch-approve action would be more machinery
 * than that queue size ever justifies.
 *
 * Scoped to rows that carry a `[data-decision]` button (leave and swap
 * decisions); a gap row's "Fill" action has none, so it is untouched.
 */
export function decisionForKey(event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): 'approve' | 'decline' | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  return ({ a: 'approve', d: 'decline' } as const)[event.key.toLowerCase()] ?? null;
}

export function QueueKeys({ className, children }: { className?: string; children: ReactNode }) {
  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const decision = decisionForKey(event);
    if (!decision) return;
    const row = (document.activeElement as HTMLElement | null)?.closest('li');
    const button = row?.querySelector<HTMLButtonElement>(`[data-decision="${decision}"]`);
    if (!button || button.disabled) return;
    event.preventDefault();
    button.click();
  }

  return <ul onKeyDown={onKeyDown} className={className}>{children}</ul>;
}
