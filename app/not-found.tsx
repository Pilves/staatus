import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { BrandMark } from '@/components/brand-mark';
import { parseHost } from '@/lib/tenant/host';
import { resolveBusinessId } from '@/lib/tenant/resolver';

const linkClass = 'inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/** The platform apex, with the request's port outside production like the admin's tenant links. */
function apexOrigin(root: string, requestHost: string): string {
  const url = new URL(`${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${root}`);
  if (process.env.NODE_ENV !== 'production') url.port = new URL(`http://${requestHost}`).port;
  return url.origin;
}

// Read in place of the intended page's metadata whenever a route 404s
// (a missing path, or `notFound` from a layout or generateMetadata).
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('M18Shared');
  return { title: `${t('notFoundTitle')} | Staatus` };
}

export default async function NotFound() {
  const t = await getTranslations('M18Shared');
  const home = await getTranslations('HomePage');
  const requestHost = (await headers()).get('host') ?? '';
  const root = process.env.APP_ROOT_DOMAIN ?? '';
  const host = parseHost(requestHost, root);
  const knownTenant = host.kind === 'tenant' && Boolean(await resolveBusinessId(host.subdomain));

  // A tenant-shaped host nobody holds: its "home page" is this same 404, so the
  // way on is the apex and its workspace finder. Says nothing the host did not.
  if (host.kind === 'tenant' && !knownTenant) {
    const apex = apexOrigin(root, requestHost);
    return (
      <main className="mx-auto max-w-2xl px-6 py-16 sm:px-8">
        <p className="text-lg font-semibold">{home('title')}</p>
        <h1 className="mt-10 text-3xl font-medium">{t('workspaceNotFoundTitle')}</h1>
        <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{t('workspaceNotFoundBody', { host: `${host.subdomain}.${root}` })}</p>
        <div className="mt-6 flex flex-wrap gap-x-6">
          <a href={`${apex}/#sign-in`} className={linkClass}>{t('findWorkspace')}</a>
          <a href={`${apex}/`} className={linkClass}>{t('platformHome')}</a>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-16 sm:px-8">
      {/* The tenant's own logo when the host names one (§2.3); BrandMark resolves it from the host. */}
      <p className="text-lg font-semibold">{knownTenant ? <BrandMark /> : home('title')}</p>
      <h1 className="mt-10 text-3xl font-medium">{t('notFoundTitle')}</h1>
      <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('notFoundBody')}</p>
      <Link href="/" className={`mt-6 ${linkClass}`}>{t('backHome')}</Link>
    </main>
  );
}
