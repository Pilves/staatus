import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy Settings' client components use, not the other owner sections'.
export default function OwnerSettingsLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerSettings">{children}</ClientMessages>;
}
