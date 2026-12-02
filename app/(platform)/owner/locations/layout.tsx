import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy the staffing pages' client components use, not the other owner sections'.
export default function OwnerStaffingLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerStaffing">{children}</ClientMessages>;
}
