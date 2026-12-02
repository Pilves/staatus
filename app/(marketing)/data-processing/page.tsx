import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { LegalPage } from '@/components/landing/legal-page';
import { legalPaths, localeAlternates, supportEmail } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  if ((await headers()).get('x-tenant-kind') !== 'apex') notFound();
  const t = await getTranslations('PublicLegal');
  // The ET title carries a soft hyphen for the page heading; a tab title has no line to break.
  return { title: `${t('dataProcessing.title').replaceAll('\u00ad', '')} | Staatus`, description: t('dataProcessing.intro', { email: supportEmail() }), alternates: localeAlternates(legalPaths.dataProcessing, (await getLocale()) === 'et' ? 'et' : 'en') };
}

export default function Page() {
  return <LegalPage document="dataProcessing" />;
}
