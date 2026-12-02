import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy the People pages' client components use, not the other owner sections'.
export default function OwnerPeopleLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerPeople">{children}</ClientMessages>;
}
