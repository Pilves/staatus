import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { LegalLinks } from '@/components/landing/legal-page';
import { LocaleSwitch } from '@/components/landing/locale-switch';
import { ConfirmWorkspace } from '@/components/landing/confirm-workspace';
import { RegisterForm } from '@/components/landing/register-form';
import { isSignupHost, signupRootDomain } from '@/lib/auth/signup-host';
import { localeAlternates, localePath, supportEmail } from '@/lib/site';

type RegisterPageProps = { searchParams?: Promise<{ business?: string | string[]; confirm?: string | string[] }> };

export async function generateMetadata({ searchParams }: RegisterPageProps = {}): Promise<Metadata> {
  if (!isSignupHost((await headers()).get('host'))) notFound();
  const t = await getTranslations('Register');
  const locale = (await getLocale()) === 'et' ? 'et' : 'en';
  if ((await searchParams)?.confirm === '1') return { title: t('confirmTitle'), robots: { index: false, follow: false } };
  return { title: t('pageTitle'), description: t('intro'), alternates: localeAlternates('/register', locale) };
}

export default async function RegisterPage({ searchParams }: RegisterPageProps = {}) {
  if (!isSignupHost((await headers()).get('host'))) notFound();
  const search = await searchParams;
  const business = search?.business;
  const confirming = search?.confirm === '1';
  const prefill = typeof business === 'string' && business.trim() && business.length <= 200 && ![...business].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ? business.trim() : '';
  const t = await getTranslations('Register');
  const landing = await getTranslations('Landing');
  const legal = await getTranslations('PublicLegal');
  const locale = (await getLocale()) === 'et' ? 'et' : 'en';
  const muted = 'text-zinc-600 dark:text-zinc-400';
  const link = 'inline-flex min-h-11 items-center underline underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent';
  return (
    <div className="landing mx-auto max-w-3xl px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] pb-12 sm:px-8">
      <header className="flex min-h-20 items-center justify-between gap-6 border-b border-zinc-300 dark:border-zinc-700">
        <Link href={localePath('/', locale)} className={link}>{legal('home')}</Link>
        {!confirming && <LocaleSwitch current={locale} path={prefill ? `/register?${new URLSearchParams({ business: prefill })}` : '/register'} label={landing('footerLanguage')} compact />}
      </header>
      <main className="py-10 sm:py-16">
        <h1 className="text-4xl font-medium tracking-tight text-balance">{t(confirming ? 'confirmTitle' : 'title')}</h1>
        <p className={`mt-4 max-w-[60ch] text-lg leading-8 ${muted}`}>{t(confirming ? 'confirmIntro' : 'intro')}</p>
        <div className="mt-10">
          {confirming ? <ConfirmWorkspace rootDomain={signupRootDomain()} supportEmail={supportEmail()} /> : <RegisterForm rootDomain={signupRootDomain()} supportEmail={supportEmail()} initialBusiness={prefill} />}
        </div>
        <p className={`mt-8 text-sm ${muted}`}>
          {landing('contactFallback')}{' '}
          <a href={`mailto:${supportEmail()}`} className={link}>{supportEmail()}</a>
        </p>
      </main>
      <footer className={`flex flex-wrap gap-x-6 border-t border-zinc-300 pt-6 text-sm dark:border-zinc-700 ${muted}`}>
        <LegalLinks t={legal} locale={locale} />
      </footer>
    </div>
  );
}
