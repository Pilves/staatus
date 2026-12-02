import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy the Schedule pages' client components use, not the other owner sections'.
export default function OwnerScheduleLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerSchedule">{children}</ClientMessages>;
}
