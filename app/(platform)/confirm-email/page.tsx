import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth/auth-shell';
import { EmailChangeForm } from '@/components/auth/email-change-form';
import { getRequestTenantContext } from '@/lib/tenant/context';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('EmailChangeConfirm');
  return { title: t('title'), description: t('description'), robots: { index: false, follow: false } };
}

/** The link an admin-requested email change mails to the new address (ADR 0052); tenant hosts only. */
export default async function ConfirmEmailPage() {
  if ((await getRequestTenantContext()).kind !== 'tenant') notFound();
  const t = await getTranslations('EmailChangeConfirm');
  return (
    <AuthShell>
      <EmailChangeForm heading={{ title: t('title'), description: t('description') }} />
    </AuthShell>
  );
}
