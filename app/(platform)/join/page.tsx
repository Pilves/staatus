import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth/auth-shell';
import { JoinForm } from '@/components/auth/join-form';
import { JOIN_REQUEST_DAYS } from '@/lib/people/join-link';
import { getRequestTenantContext, getTenantBusiness } from '@/lib/tenant/context';

// The join link (ADR 0060) opens this page with its token in the fragment, so
// the server never sees it at render; the form checks it with a POST.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('JoinLink');
  return { title: t('pageTitle'), robots: { index: false, follow: false } };
}

export default async function JoinPage() {
  const context = await getRequestTenantContext();
  if (context.kind !== 'tenant') notFound();
  const tenant = await getTenantBusiness(context.businessId);
  return (
    <AuthShell>
      <JoinForm business={tenant?.name ?? ''} days={JOIN_REQUEST_DAYS} />
    </AuthShell>
  );
}
