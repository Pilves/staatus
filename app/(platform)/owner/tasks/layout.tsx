import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy Tasks' client components use, not the other owner sections'.
export default function OwnerTasksLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerTasks">{children}</ClientMessages>;
}
