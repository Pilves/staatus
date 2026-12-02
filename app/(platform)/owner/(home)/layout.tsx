import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy the setup checklist's client components use, not the other owner sections'.
export default function OwnerHomeLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerHome">{children}</ClientMessages>;
}
