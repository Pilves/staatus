/**
 * The public origin and whether search engines may index this deployment.
 *
 * Edge-safe (middleware imports it). Dev and production run the same image
 * and differ only in `APP_ROOT_DOMAIN`, so that is the signal: only the
 * production root is indexed. Dev (olek.app, with its public demo tenant),
 * local and any other root stay out of search results — fail closed.
 */
export const productionRootDomain = 'staatus.work';

export const sourceRepositoryUrl = 'https://github.com/Pilves/staatus';

export function siteOrigin(): string {
  return `https://${process.env.APP_ROOT_DOMAIN || 'olek.app'}`;
}

export function isIndexedDeployment(): boolean {
  return (process.env.APP_ROOT_DOMAIN ?? '').trim().toLowerCase() === productionRootDomain;
}

export type SiteLocale = 'et' | 'en';

export const legalPaths = {
  privacy: '/privacy', terms: '/terms', dataProcessing: '/data-processing', subprocessors: '/subprocessors',
} as const;

/**
 * The public apex pages. Each is served in Estonian at its path and in English
 * under `/en` (owner decision 2026-10-01: Estonia is the market, and a crawler
 * sends no locale cookie, so each language needs a URL of its own). The path
 * alone picks the language; workspaces, admin and sign-in keep the cookie.
 */
export const publicPaths = ['/', '/register', ...Object.values(legalPaths)];

export function localePath(path: string, locale: SiteLocale): string {
  return locale === 'en' ? `/en${path === '/' ? '' : path}` : path;
}

export function localeUrl(path: string, locale: SiteLocale): string {
  return `${siteOrigin()}${localePath(path, locale)}`;
}

/** A page's self-canonical and its hreflang set; `x-default` is the Estonian page. */
export function localeAlternates(path: string, locale: SiteLocale) {
  return {
    canonical: localeUrl(path, locale),
    languages: { et: localeUrl(path, 'et'), en: localeUrl(path, 'en'), 'x-default': localeUrl(path, 'et') },
  };
}

/** The public page and language a request path names, or null for any other path. */
export function publicPage(pathname: string): { path: string; locale: SiteLocale } | null {
  const english = pathname === '/en' || pathname.startsWith('/en/');
  const path = english ? pathname.slice(3) || '/' : pathname;
  return publicPaths.includes(path) ? { path, locale: english ? 'en' : 'et' } : null;
}

/**
 * The public support and privacy address: `SUPPORT_EMAIL_ADDRESS` when set
 * (the mailbox the Resend relay forwards, the project documentation),
 * otherwise hello@ on the deployment's root domain. 
 *
 */
export function supportEmail(): string {
  return process.env.SUPPORT_EMAIL_ADDRESS?.trim() || `hello@${process.env.APP_ROOT_DOMAIN || 'olek.app'}`;
}
