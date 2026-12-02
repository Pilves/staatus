import { ArrowsLeftRight } from '@phosphor-icons/react/dist/ssr';
import { useTranslations } from 'next-intl';
import { icon } from '@/components/icon';
import type { SwapView } from '@/modules/scheduling/server/swaps';

/**
 * One of the employee's own shifts with an undecided request to give it away
 * (§3.8): `offered` while an offer to anyone waits for a taker,
 * `pending` for a named swap or an offer a colleague accepted. The shift is
 * still theirs until the request is approved or taken; `swapId` is what
 * Withdraw takes back.
 */
export type PendingOffer = { swapId: string; kind: 'offered' | 'pending' };

/** The employee's undecided offers by shift id, from `listMySwaps`' own requests. A claim gives nothing away. */
export function pendingOffers(outgoing: SwapView[]): Record<string, PendingOffer> {
  return Object.fromEntries(outgoing
    .filter((swap) => swap.kind === 'swap' && (swap.status === 'pending' || swap.status === 'accepted'))
    .map((swap): [string, PendingOffer] => [swap.shiftId, { swapId: swap.id, kind: swap.status === 'pending' && swap.toName === null ? 'offered' : 'pending' }]));
}

/**
 * The swap icon and its word. In a calendar chip, which is a thumb wide, the
 * icon alone, its word for screen readers and as the tooltip; it follows the
 * chip's own alignment and colour.
 */
export function OfferMark({ kind, chip = false }: { kind: PendingOffer['kind']; chip?: boolean }) {
  const t = useTranslations('EmployeeSwaps');
  const label = t(kind === 'offered' ? 'markOffered' : 'markPending');
  return chip
    ? <span className="mt-0.5 block leading-none" title={label}><ArrowsLeftRight size={12} className="inline-block" {...icon} /><span className="sr-only">{label}</span></span>
    : <span className="inline-flex items-center gap-1.5 text-sm font-medium"><ArrowsLeftRight size={16} className="shrink-0" {...icon} />{label}</span>;
}
