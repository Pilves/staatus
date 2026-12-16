import { getLocale, getTranslations } from 'next-intl/server';
import { localeUrl, siteOrigin, sourceRepositoryUrl, supportEmail } from '@/lib/site';

export async function StructuredData() {
  const t = await getTranslations('Landing');
  const origin = siteOrigin();
  // The page's own language: its URL, and the description and offer names it carries.
  const locale = (await getLocale()) === 'et' ? 'et' : 'en';
  const page = localeUrl('/', locale);
  const organization = {
    '@type': 'Organization',
    '@id': `${origin}/#organization`,
    name: 'CHAIDLA OÜ',
    url: origin,
    email: supportEmail(),
    identifier: { '@type': 'PropertyValue', propertyID: 'Estonian Business Register code', value: '16834440' },
    // Same address as PublicLegal.company.
    address: { '@type': 'PostalAddress', streetAddress: 'Toome pst 31', postalCode: '10913', addressRegion: 'Harjumaa', addressCountry: 'EE' },
    contactPoint: { '@type': 'ContactPoint', contactType: 'customer support', email: supportEmail(), availableLanguage: ['et', 'en'] },
  };
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      organization,
      { '@type': 'WebSite', '@id': `${origin}/#website`, url: origin, name: 'Staatus', inLanguage: ['et', 'en'], publisher: { '@id': organization['@id'] } },
      {
        '@type': 'SoftwareApplication',
        name: 'Staatus',
        url: page,
        description: t('summary'),
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        inLanguage: ['et', 'en'],
        countriesSupported: 'EE',
        publisher: { '@id': organization['@id'] },
        isAccessibleForFree: true,
        license: 'https://opensource.org/licenses/MIT',
        sameAs: [sourceRepositoryUrl],
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR', url: `${page}#pricing` },
      },
    ],
  };
  // `<` escaped so no string in the data can close the script element.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(graph).replace(/</g, '\\u003c') }} />;
}
