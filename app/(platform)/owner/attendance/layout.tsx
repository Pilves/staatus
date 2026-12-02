import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy the Attendance pages' client components use, not the other owner sections'.
export default function OwnerAttendanceLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerAttendance">{children}</ClientMessages>;
}
