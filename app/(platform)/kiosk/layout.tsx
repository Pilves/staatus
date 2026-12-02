import type { ReactNode } from 'react';
import { ClientMessages } from '@/components/client-messages';

// The browser gets only the copy this page's client components use.
export default function KioskLayout({ children }: { children: ReactNode }) {
  return <ClientMessages area="kiosk">{children}</ClientMessages>;
}
