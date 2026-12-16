import type { CSSProperties } from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { CopyAddress } from '@/components/landing/copy-address';
import { WorkspaceLogin } from '@/components/landing/workspace-login';
import { LegalLinks } from '@/components/landing/legal-page';
import { LocaleSwitch } from '@/components/landing/locale-switch';
import { Pricing } from '@/components/landing/pricing';
import { Sequence } from '@/components/landing/sequence';
import { SmoothScroll } from '@/components/landing/smooth-scroll';
import { StructuredData } from '@/components/landing/structured-data';
import { localeAlternates, localePath, siteOrigin, sourceRepositoryUrl, supportEmail } from '@/lib/site';
import { ThemeToggle } from '@/components/theme-switcher';
import { ScheduleDemo } from '@/components/landing/schedule-demo';

export async function generateMetadata(): Promise<Metadata> {
  if ((await headers()).get('x-tenant-kind') !== 'apex') notFound();
  const t = await getTranslations('Landing');
  const locale = (await getLocale()) === 'et' ? 'et' : 'en';
  const image = { url: `${siteOrigin()}/landing/schedule-${locale}-light.png`, width: 1200, height: 630, alt: t('productAlt') };
  const alternates = localeAlternates('/', locale);
  return {
    title: t('pageTitle'),
    description: t('pageDescription'),
    alternates,
    openGraph: {
      type: 'website',
      title: t('pageTitle'),
      description: t('pageDescription'),
      url: alternates.canonical,
      siteName: 'Staatus',
      locale: locale === 'et' ? 'et_EE' : 'en_GB',
      alternateLocale: locale === 'et' ? 'en_GB' : 'et_EE',
      images: [image],
    },
    twitter: { card: 'summary_large_image', title: t('pageTitle'), description: t('pageDescription'), images: [image] },
  };
}

export default async function LandingPage() {
  if ((await headers()).get('x-tenant-kind') !== 'apex') notFound();

  const t = await getTranslations('Landing');
  const workspace = await getTranslations('PublicWorkspace');
  const legal = await getTranslations('PublicLegal');
  const pricing = await getTranslations('Pricing');
  const locale = (await getLocale()) === 'et' ? 'et' : 'en';
  const order = (i: number) => ({ '--i': i }) as CSSProperties;
  const gutter = 'px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] sm:px-8';
  const muted = 'text-zinc-600 dark:text-zinc-400';
  const heading = 'text-3xl font-medium tracking-tight text-balance md:text-4xl';
  const register = localePath('/register', locale);
  const email = supportEmail();
  const cta = 'inline-flex min-h-12 touch-manipulation items-center rounded-md bg-accent px-5 text-base font-medium text-[var(--on-accent)] outline-offset-4 hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-accent active:translate-y-px';

  return (
    <div className="landing isolate min-h-dvh">
      <SmoothScroll />
      <StructuredData />
      <header className={`mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-4 border-b border-zinc-300 py-2 dark:border-zinc-700 ${gutter}`}>
        <span className="text-lg font-semibold tracking-tight">Staatus</span>
        <nav className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 sm:gap-x-6" aria-label={t('navigationLabel')}>
          <ThemeToggle />
          <LocaleSwitch current={locale} path="/" label={t('footerLanguage')} compact />
          <a href="#pricing" className="inline-flex min-h-11 items-center whitespace-nowrap text-sm underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{pricing('nav')}</a>
          <a href="#sign-in" className="inline-flex min-h-11 items-center whitespace-nowrap text-sm underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{workspace('signIn')}</a>
          <a href={register} className="hidden min-h-11 items-center rounded-md border border-zinc-500 px-4 text-sm font-medium outline-offset-4 hover:border-accent focus-visible:outline-2 focus-visible:outline-accent sm:inline-flex">{t('heroCta')}</a>
        </nav>
      </header>

      <main>
        <section className={`mx-auto max-w-7xl pt-12 pb-16 sm:pt-16 sm:pb-20 ${gutter}`}>
          <h1 className="max-w-[17ch] text-4xl font-medium leading-[1.12] tracking-[-0.03em] text-balance sm:text-5xl lg:text-[3.5rem]">{t('heroTitle')}</h1>
          <div className="mt-6 sm:mt-10"><ScheduleDemo registerPath={register} /></div>
          <p className="mt-6"><a href={register} className={cta}>{t('heroCta')}</a></p>
        </section>

        <section id="workflow" className={`mx-auto max-w-7xl scroll-mt-8 border-t border-zinc-300 py-16 sm:py-20 dark:border-zinc-700 ${gutter}`}>
          <div className="grid gap-12 lg:grid-cols-12 lg:gap-20">
            <div className="lg:col-span-5">
              <h2 className={heading}>{t('workflowTitle')}</h2>
              <p className={`mt-5 text-lg leading-8 ${muted}`}>{t('heroSubtitle')}</p>
              <p className={`mt-4 text-sm leading-6 ${muted}`}>{t('summary')}</p>
              <p className={`mt-5 text-lg leading-8 ${muted}`}>{t('workflowBody')}</p>
              <p className={`mt-8 mb-3 text-sm ${muted}`}>{t('todaySampleLabel')}</p>
              <Sequence as="ol" className="space-y-3">
                {[1, 2].map((n) => (
                  <li key={n} style={order(n - 1)} className="max-w-[34ch] rounded-lg rounded-tl-sm bg-zinc-100 px-4 py-3 dark:bg-zinc-900">
                    <p className={`text-sm font-medium ${muted}`}>{t(`chat${n}From`)}</p>
                    <p className="mt-1 text-base leading-6">{t(`chat${n}Text`)}</p>
                  </li>
                ))}
              </Sequence>
            </div>
            <div className="lg:col-span-7">
              <ol className="space-y-8">
                {[1, 2, 3].map((n) => (
                  <li key={n}>
                    <h3 className="text-xl font-medium tracking-tight">{t(`workflowStep${n}Title`)}</h3>
                    <p className={`mt-2 max-w-[60ch] text-base leading-7 ${muted}`}>{t(`workflowStep${n}Body`)}</p>
                  </li>
                ))}
              </ol>
              <div className="mt-8 border-t border-zinc-300 pt-6 dark:border-zinc-700">
                <h3 className="text-xl font-medium tracking-tight">{t('rulesTitle')}</h3>
                <p className={`mt-2 max-w-[60ch] text-base leading-7 ${muted}`}>{t('rulesBody')}</p>
              </div>
            </div>
          </div>
        </section>

        <section className={`mx-auto max-w-7xl border-t border-zinc-300 py-16 sm:py-20 dark:border-zinc-700 ${gutter}`}>
          <div className="grid gap-10 lg:grid-cols-12 lg:gap-20">
            <div className="lg:col-span-7">
              <h2 className={heading}>{t('employeeTitle')}</h2>
              <p className={`mt-5 max-w-[60ch] text-lg leading-8 ${muted}`}>{t('employeeBody')}</p>
              <p className={`mt-4 max-w-[65ch] text-base leading-7 ${muted}`}>{t('employeeNotifications')}</p>
            </div>
            <div className="lg:col-span-5">
              <h3 className="text-xl font-medium tracking-tight">{t('attendanceTitle')}</h3>
              <p className={`mt-3 max-w-[60ch] text-base leading-7 ${muted}`}>{t('attendanceBody')}</p>
            </div>
          </div>
        </section>

        <section id="pricing" className={`mx-auto max-w-7xl scroll-mt-8 border-t border-zinc-300 py-16 sm:py-20 dark:border-zinc-700 ${gutter}`}>
          <div className="grid gap-10 lg:grid-cols-12 lg:gap-20">
            <div className="lg:col-span-5">
              <h2 className={heading}>{pricing('title')}</h2>
              <p className={`mt-5 max-w-[48ch] text-lg leading-8 ${muted}`}>{pricing('intro')}</p>
              <p className={`mt-4 max-w-[48ch] text-base leading-7 ${muted}`}>{pricing('setup')}</p>
              <p className="mt-6"><a href={register} className={cta}>{t('heroCta')}</a></p>
            </div>
            <div className="lg:col-span-7">
              <Pricing muted={muted} />
            </div>
          </div>
        </section>

        <section id="demo" className={`mx-auto max-w-7xl scroll-mt-8 border-t border-zinc-300 py-16 sm:py-20 dark:border-zinc-700 ${gutter}`}>
          <div className="grid gap-10 md:grid-cols-12 md:gap-12">
            <div className="md:col-span-5">
              <h2 className={heading}>{t('contactTitle')}</h2>
              <p className={`mt-5 max-w-[44ch] text-lg leading-8 ${muted}`}>{t('contactBody')}</p>
              <p className={`mt-6 max-w-[48ch] text-base leading-7 ${muted}`}>{t('platformBody')}</p>
            </div>
            <div className="md:col-span-6 md:col-start-7">
              <p className="text-base leading-7">{t('registerBody')}</p>
              <p className="mt-6"><a href={register} className={cta}>{t('heroCta')}</a></p>
              <p className={`mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm ${muted}`}>
                <span>{t('contactFallback')}</span>
                <a href={`mailto:${email}`} className="inline-flex min-h-11 touch-manipulation items-center text-zinc-950 underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent active:translate-y-px dark:text-zinc-50">{email}</a>
                <CopyAddress address={email} label={t('contactCopy')} copied={t('contactCopied')} error={t('contactCopyError')} />
              </p>
            </div>
          </div>
        </section>
        <WorkspaceLogin rootDomain={process.env.APP_ROOT_DOMAIN || 'olek.app'} />
      </main>
      <footer className={`mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t border-zinc-300 py-8 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400 ${gutter}`}>
        <p>{t('footerTagline')}</p>
        <LegalLinks t={legal} locale={locale} />
        <a href={sourceRepositoryUrl} className="inline-flex min-h-11 items-center underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
          {t('footerSource')}
        </a>
        <span>{t('footerCopyright', { year: new Date().getFullYear() })}</span>
      </footer>
    </div>
  );
}
