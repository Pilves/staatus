import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { legalPaths, localePath, supportEmail, type SiteLocale } from '@/lib/site';
import { parseHost } from '@/lib/tenant/host';
import { LocaleSwitch } from './locale-switch';

export { legalPaths };
type Vendor = { name: string; purpose: string; data: string; location: string };

export async function LegalPage({ document }: { document: keyof typeof legalPaths }) {
  const host = (await headers()).get('host');
  if (parseHost(host, process.env.APP_ROOT_DOMAIN ?? '').kind !== 'apex') notFound();
  const t = await getTranslations('PublicLegal');
  const landing = await getTranslations('Landing');
  const locale = (await getLocale()) === 'et' ? 'et' : 'en';
  const email = supportEmail();
  // Read raw, so the `{email}` placeholder is filled here rather than by ICU.
  const sections = (Object.values(t.raw(`${document}.sections`)) as { title: string; body: string }[])
    .map(({ title, body }) => ({ title, body: body.replaceAll('{email}', email) }));
  // Sentry receives data only once a DSN is configured (ADR 0016).
  const vendors = document === 'subprocessors'
    ? Object.entries(t.raw('subprocessors.vendors') as Record<string, Vendor>).filter(([key]) => key !== 'sentry' || process.env.SENTRY_DSN)
    : [];
  const linkStyle = 'inline-flex min-h-11 items-center underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent';
  return (
    <div className="landing mx-auto max-w-3xl px-6 pb-12 sm:px-8">
      <header className="flex min-h-20 items-center justify-between gap-6 border-b border-zinc-300 dark:border-zinc-700">
        <Link href={localePath('/', locale)} className={linkStyle}>{t('home')}</Link>
        <LocaleSwitch current={locale} path={legalPaths[document]} label={landing('footerLanguage')} compact />
      </header>
      <main className="py-10 sm:py-16">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">CHAIDLA OÜ · Staatus</p>
        <h1 className="mt-3 text-4xl font-medium tracking-tight text-balance hyphens-manual wrap-break-word">{t(`${document}.title`)}</h1>
        <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-400">{t('updated')}</p>
        <p className="mt-6 text-lg leading-8">{t(`${document}.intro`, { email })}</p>
        {vendors.length > 0 && (
          <ul className="mt-10 divide-y divide-zinc-300 border-y border-zinc-300 dark:divide-zinc-700 dark:border-zinc-700">
            {vendors.map(([key, vendor]) => (
              <li key={key} className="py-6">
                <h2 className="text-xl font-medium tracking-tight">{vendor.name}</h2>
                <dl className="mt-3 grid gap-x-6 gap-y-2 leading-7 sm:grid-cols-[9rem_1fr]">
                  {(['purpose', 'data', 'location'] as const).map((field) => (
                    <div key={field} className="contents">
                      <dt className="text-sm leading-7 text-zinc-600 dark:text-zinc-400">{t(`subprocessors.fields.${field}`)}</dt>
                      <dd className="text-zinc-700 dark:text-zinc-300">{vendor[field]}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-10 space-y-9">
          {sections.map(({title, body}, index) => (
            <section key={title} aria-labelledby={`section-${index}`}>
              <h2 id={`section-${index}`} className="text-xl font-medium tracking-tight">{title}</h2>
              <p className="mt-3 leading-7 text-zinc-700 dark:text-zinc-300">{body}</p>
            </section>
          ))}
        </div>
        {document === 'privacy' && (
          <ul className="mt-8 space-y-2 text-sm">
            <li><a className={linkStyle} href="https://developers.google.com/terms/api-services-user-data-policy">{t('links.googlePolicy')}</a></li>
            <li><a className={linkStyle} href="https://myaccount.google.com/connections">{t('links.googleAccount')}</a></li>
            <li><a className={linkStyle} href="https://www.aki.ee/">{t('links.dataProtectionAuthority')}</a></li>
          </ul>
        )}
      </main>
      <footer className="border-t border-zinc-300 pt-6 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
        <LegalLinks t={t} locale={locale} current={document} />
        <a href={`mailto:${email}`} className={`${linkStyle} break-all`}>{t('contact', { email })}</a>
        <p className="mt-2">{t('company')}</p>
      </footer>
    </div>
  );
}

/** Footer links to every public legal document, shared by the landing and legal pages. */
export function LegalLinks({ t, locale, current }: { t: (key: string) => string; locale: SiteLocale; current?: keyof typeof legalPaths }) {
  return (
    <nav aria-label={t('navigation')} className="flex flex-wrap gap-x-6">
      {(Object.keys(legalPaths) as (keyof typeof legalPaths)[]).map((document) => (
        <a key={document} href={localePath(legalPaths[document], locale)} aria-current={document === current ? 'page' : undefined}
          className="inline-flex min-h-11 items-center underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
          {t(`${document}.title`)}
        </a>
      ))}
    </nav>
  );
}
