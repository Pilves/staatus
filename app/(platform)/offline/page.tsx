import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { OfflineShifts } from '@/components/pwa/offline-shifts';
import { getRequestTenantContext } from '@/lib/tenant/context';

export async function generateMetadata() {
  const t = await getTranslations('Offline');
  return { title: t('pageTitle') };
}

/**
 * What the service worker answers when a navigation has no network.
 * It reads no session and holds no personal data, because the worker keeps a
 * copy of it: the shifts come from the device, in the browser.
 */
export default async function OfflinePage() {
  const context = await getRequestTenantContext();
  if (context.kind !== 'tenant') notFound();
  const t = await getTranslations('Offline');
  const brand = await getTranslations('HomePage');

  return (
    <main className="mx-auto max-w-2xl px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-[max(2rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:px-8">
      <p className="text-lg font-semibold">{brand('title')}</p>
      <h1 className="mt-10 text-3xl font-medium">{t('title')}</h1>
      <OfflineShifts tenant={context.subdomain} />
      <Link href="/" className="mt-10 inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('retry')}</Link>
    </main>
  );
}
