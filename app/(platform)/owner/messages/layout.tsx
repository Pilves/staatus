import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy Messages' client components use, not the other owner sections'.
export default function OwnerMessagesLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerMessages">{children}</ClientMessages>;
}
