import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { LegalPage } from '@/components/landing/legal-page';
import { legalPaths, localeAlternates, supportEmail } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  if ((await headers()).get('x-tenant-kind') !== 'apex') notFound();
  const t = await getTranslations('PublicLegal');
  return {
    title: `${t('terms.title')} | Staatus`,
    description: t('terms.intro', { email: supportEmail() }),
    alternates: localeAlternates(legalPaths.terms, (await getLocale()) === 'et' ? 'et' : 'en'),
  };
}

export default function Page() {
  return <LegalPage document="terms" />;
}
