import type { ReactNode } from 'react';
import { AccessDenied, accessDeniedMetadata } from '@/components/auth/workspace-entry';
import { ClientMessages } from '@/components/client-messages';
import { OwnerShell } from '@/components/shell/owner-shell';
import { requirePageAccess } from '@/lib/auth/page-access';

export const generateMetadata = () => accessDeniedMetadata(['owner', 'location_manager']);

export default async function OwnerLayout({ children }: { children: ReactNode }) {
  // The scheduling pages under here are a location manager's too (§3.6). What
  // they may see of each one is decided by the operation the page reads, not by
  // this gate; the owner-only settings pages add their own.
  const access = await requirePageAccess(['owner', 'location_manager']);

  return <ClientMessages area="owner">{access ? <OwnerShell access={access}>{children}</OwnerShell> : <AccessDenied />}</ClientMessages>;
}
