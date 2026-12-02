import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { getWorkspacePath, requirePageAccess } from '@/lib/auth/page-access';

export async function generateMetadata() {
  const t = await getTranslations('ModuleAccess');
  return { title: t('title') };
}

/** Bookmarks from the former subscription gate return to the user's workspace. */
export default async function ModuleUnavailablePage() {
  const identity = await requirePageAccess();
  if (!identity || identity.access.kind !== 'tenant') return <AccessDenied />;
  redirect(getWorkspacePath(identity.role));
}
