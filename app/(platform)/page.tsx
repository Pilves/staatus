import { redirect } from 'next/navigation';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { getWorkspacePath, requirePageAccess } from '@/lib/auth/page-access';

export default async function HomePage() {
  const identity = await requirePageAccess();
  if (!identity) return <AccessDenied />;
  redirect(getWorkspacePath(identity.role));
}
