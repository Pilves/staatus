import type { ReactNode } from 'react';
import { AccessDenied, accessDeniedMetadata } from '@/components/auth/workspace-entry';
import { ClientMessages } from '@/components/client-messages';
import { OwnerShell } from '@/components/shell/owner-shell';
import { requirePageAccess } from '@/lib/auth/page-access';

export const generateMetadata = () => accessDeniedMetadata(['owner', 'location_manager']);

/** The owner frame around /manager, so its loading skeleton keeps the shell chrome. */
export default async function ManagerLayout({ children }: { children: ReactNode }) {
  const access = await requirePageAccess(['owner', 'location_manager']);
  return <ClientMessages area="manager">{access ? <OwnerShell access={access} compact>{children}</OwnerShell> : <AccessDenied />}</ClientMessages>;
}
