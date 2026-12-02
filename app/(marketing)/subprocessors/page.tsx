import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { LegalPage } from '@/components/landing/legal-page';
import { legalPaths, localeAlternates, supportEmail } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  if ((await headers()).get('x-tenant-kind') !== 'apex') notFound();
  const t = await getTranslations('PublicLegal');
  return { title: `${t('subprocessors.title')} | Staatus`, description: t('subprocessors.intro', { email: supportEmail() }), alternates: localeAlternates(legalPaths.subprocessors, (await getLocale()) === 'et' ? 'et' : 'en') };
}

export default function Page() {
  return <LegalPage document="subprocessors" />;
}
