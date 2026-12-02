import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy this page's client components use.
export default function ModuleUnavailableLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="moduleUnavailable">{children}</ClientMessages>;
}
