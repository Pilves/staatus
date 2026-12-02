import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy the task pages' client components use, not the rest of the portal's.
export default function EmployeeTasksLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="employeeTasks">{children}</ClientMessages>;
}
