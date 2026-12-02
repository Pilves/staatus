import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy Billing's client components use, not the other owner sections'.
export default function OwnerBillingLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerBilling">{children}</ClientMessages>;
}
