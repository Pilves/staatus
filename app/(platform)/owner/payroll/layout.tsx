import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy Payroll's client components use, not the other owner sections'.
export default function OwnerPayrollLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="ownerPayroll">{children}</ClientMessages>;
}
