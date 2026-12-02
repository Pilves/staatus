import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getLocale, getTranslations } from 'next-intl/server';

const locales = ['en', 'et'] as const;
type Locale = (typeof locales)[number];

export async function setLocale(formData: FormData) {
  'use server';
  const requested = formData.get('locale');
  const locale: Locale = requested === 'et' ? 'et' : 'en';
  (await cookies()).set('locale', locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' });
  // The locale cookie changes every rendered string, not one route's data.
  revalidatePath('/', 'layout');
}

/**
 * Product shell locale control. A server action writes the same `locale` cookie
 * `i18n/request.ts` reads, so no client component and no user column is needed.
 */
export async function LocaleSwitcher() {
  const current = await getLocale();
  const t = await getTranslations('LocaleSwitcher');

  return (
    <form action={setLocale} aria-label={t('label')} className="flex items-center gap-3">
      {locales.map((locale) => {
        const active = locale === current;
        return (
          <button
            key={locale}
            type="submit"
            name="locale"
            value={locale}
            lang={locale}
            aria-current={active ? 'true' : undefined}
            className={`inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent active:translate-y-px ${active ? 'font-medium underline decoration-accent decoration-2' : 'text-zinc-600 hover:underline dark:text-zinc-400'}`}
          >
            {t(locale)}
            {/* The Estonian copy is still under review (heybegin item 17); drop this once it is. */}
            {locale === 'et' && <span className="ml-1.5 rounded-full border border-accent px-1.5 text-[0.625rem] leading-4 font-medium text-accent">{t('beta')}</span>}
          </button>
        );
      })}
    </form>
  );
}
