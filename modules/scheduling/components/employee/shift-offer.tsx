'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useDelayedPending } from './use-delayed-pending';

export type ShiftOfferOutcome = 'offered' | 'taken' | 'alreadyOffered' | 'notOfferable' | 'failed';

/**
 * Offers one of the employee's shifts to any eligible colleague: the same
 * request the swap form sends with nobody chosen under "Offer to". `taken`
 * when it went at once to an available colleague (ADR 0058).
 */
export async function offerShift(shiftId: string): Promise<ShiftOfferOutcome> {
  try {
    const response = await fetch('/api/employee/swaps', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shiftId, targetEmployeeId: null, note: null }),
    });
    const body = await response.json().catch(() => null) as { error?: string; swap?: { status?: string } } | null;
    if (response.ok) return body?.swap?.status === 'approved' ? 'taken' : 'offered';
    if (body?.error === 'swap_exists') return 'alreadyOffered';
    // `proposeSwap` answers `shift_not_mine` for a shift that has passed or
    // whose period was superseded since the warning was shown.
    if (body?.error === 'shift_unavailable' || body?.error === 'shift_not_mine') return 'notOfferable';
    return 'failed';
  } catch {
    return 'failed';
  }
}

/** One offer in flight at a time; outcomes are kept per shift for as long as the surface is open. */
export function useShiftOffers() {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, ShiftOfferOutcome>>(new Map());
  const sending = useRef(false);

  async function offer(shiftId: string) {
    if (sending.current) return;
    sending.current = true;
    setPending(shiftId);
    const outcome = await offerShift(shiftId);
    setOutcomes((current) => new Map(current).set(shiftId, outcome));
    sending.current = false;
    setPending(null);
    // A taken shift has already moved; pages the nav cached must not show it as theirs.
    if (outcome === 'offered' || outcome === 'taken') router.refresh();
  }

  return { pending, outcomes, offer };
}

/**
 * What an on-shift refusal says : the warning (`children`) with the
 * offer as its action, then whatever the offer came to in its place. The
 * caller owns the element and its role, so the warning looks as it did.
 */
export function ShiftOfferNote({ shiftId, offers, children }: {
  shiftId: string;
  offers: ReturnType<typeof useShiftOffers>;
  children: ReactNode;
}) {
  const t = useTranslations('EmployeeShiftOffer');
  const outcome = offers.outcomes.get(shiftId);
  const busy = offers.pending === shiftId;
  const showPending = useDelayedPending(busy);
  const result = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);

  // The button leaves with the warning; focus follows to what replaced it,
  // and only after a press here, never on a render.
  useEffect(() => {
    if (pressed.current && outcome && outcome !== 'failed') result.current?.focus();
  }, [outcome]);

  if (outcome && outcome !== 'failed') {
    return <span ref={result} tabIndex={-1} className="focus:outline-none">{t(outcome)}</span>;
  }
  return (
    <>
      {children}{' '}
      <button type="button" disabled={offers.pending !== null} aria-busy={busy || undefined}
        onClick={() => { pressed.current = true; void offers.offer(shiftId); }}
        className="min-h-11 touch-manipulation rounded-md font-medium underline underline-offset-4 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60">
        {t(showPending ? 'offering' : 'offer')}
      </button>
      <span role="status" className="sr-only">{busy ? t('offering') : ''}</span>
      {outcome === 'failed' && !busy && <> {t('failed')}</>}
    </>
  );
}
