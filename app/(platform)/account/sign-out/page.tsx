import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth/auth-shell';
import { SignOutOptions } from '@/components/shell/sign-out-options';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { requirePageAccess } from '@/lib/auth/page-access';

export async function generateMetadata() {
  const t = await getTranslations('Shell');
  return { title: t('signOutEverywhere') };
}

export default async function SignOutOptionsPage() {
  if (!await requirePageAccess()) return <AccessDenied />;
  const t = await getTranslations('Shell');
  return <AuthShell title={t('signOutQuestion')} description={t('signOutAllDescription')}>
    <SignOutOptions copy={{
      apps: t('signOutApps'), confirm: t('signOutConfirm'), confirmApps: t('signOutConfirmApps'), cancel: t('signOutCancel'),
      failed: t('signOutFailed'), expired: t('signOutExpired'), forbidden: t('signOutForbidden'), login: t('signOutLogin'), pending: t('signOutWorking'),
    }} />
  </AuthShell>;
}
