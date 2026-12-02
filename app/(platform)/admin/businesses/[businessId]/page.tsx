import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getTranslations } from 'next-intl/server';
import { AccentForm } from '@/components/admin/accent-form';
import { BusinessEditForm } from '@/components/admin/business-edit-form';
import { LogoForm } from '@/components/settings/logo-form';
import { OwnerForm } from '@/components/admin/owner-form';
import { RegionForm } from '@/components/admin/region-form';
import { getBusinessRegion, jurisdictions } from '@/lib/admin/region';
import { getBusinessOwners } from '@/lib/admin/owners';
import { AuthShell } from '@/components/auth/auth-shell';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { setLocale } from '@/components/locale-switcher';
import { AccountMenu } from '@/components/shell/account-menu';
import type { ModuleId } from '@/lib/modules/catalog';
import { moduleAvailable } from '@/lib/modules/availability';
import { getAdminBusiness } from '@/lib/admin/businesses';
import { uuidPattern } from '@/lib/people/input';
import { requirePageAccess } from '@/lib/auth/page-access';
import { hostOrigin } from '@/lib/auth/google';
import { logAdminFailure } from '@/lib/logging';
import { db } from '@/db/client';
import { business as businessTable } from '@/db/schema';

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

export async function generateMetadata({ params }: { params: Promise<{ businessId: string }> }) {
  // A malformed id 404s below; failing here first keeps this title off that response.
  if (!uuidPattern.test((await params).businessId)) notFound();
  const t = await getTranslations('AdminOwner');
  return { title: t('pageTitle') };
}

export default async function BusinessSchedulingPage({ params }: { params: Promise<{ businessId: string }> }) {
  const access = await requirePageAccess(['admin']);
  if (!access) return <AccessDenied />;
  const { businessId } = await params;
  const t = await getTranslations('AdminScheduling');
  const ownerText = await getTranslations('AdminOwner');
  const request = await pageRequest();
  const [businessRead, ownerRead, accentRead, regionRead] = await Promise.allSettled([
    getAdminBusiness(request, businessId),
    getBusinessOwners(request, businessId),
    // `business` has no RLS (tenant root); page-level admin authority is checked above.
    db.select({ accentColor: businessTable.accentColor, logoUrl: businessTable.logoUrl })
      .from(businessTable).where(eq(businessTable.id, businessId)).limit(1),
    getBusinessRegion(request, businessId),
  ]);
  if (businessRead.status === 'rejected') logAdminFailure('schedulingRead');
  if (ownerRead.status === 'rejected') logAdminFailure('ownerRead');
  if (regionRead.status === 'rejected') logAdminFailure('regionRead');
  const summary = businessRead.status === 'fulfilled' ? businessRead.value : null;
  const ownership = ownerRead.status === 'fulfilled' ? ownerRead.value : null;
  const branding = accentRead.status === 'fulfilled' ? accentRead.value[0] ?? null : null;
  const region = regionRead.status === 'fulfilled' && 'region' in regionRead.value ? regionRead.value : null;
  for (const result of [summary, ownership]) {
    if (result && 'error' in result) {
      if (result.error === 'unauthorized') redirect('/login');
      if (result.error === 'forbidden') return <AccessDenied />;
      notFound();
    }
  }
  const business = summary && 'business' in summary ? summary.business :
    ownership && 'business' in ownership ? ownership.business : null;
  const reloadPath = `/admin/businesses/${encodeURIComponent(businessId)}`;
  if (!business) {
    return <AuthShell title={ownerText('settingsTitle')} description={ownerText('pageLoadError')}>
      <a href={reloadPath} className={linkClass}>{t('reload')}</a>
    </AuthShell>;
  }
  const tenantOrigin = new URL(hostOrigin(business.subdomain, process.env.APP_ROOT_DOMAIN || 'olek.app'));
  if (process.env.NODE_ENV !== 'production') tenantOrigin.port = new URL(`http://${request.headers.get('host')}`).port;
  const home = await getTranslations('HomePage');
  const moduleText = await getTranslations('AdminModules');
  const businessText = await getTranslations('AdminBusinesses');
  const appearance = await getTranslations('AdminAccent');
  const regionText = await getTranslations('AdminRegion');
  const moduleSection = (module: ModuleId, title: string, description: string) => (
    <li className="border-b border-zinc-300 py-3 last:border-b-0 dark:border-zinc-700">
      <h3 className="font-medium">{title}</h3>
      <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
        {moduleAvailable(module) ? description : moduleText('inDevelopment')}
      </p>
    </li>
  );

  return (
    <main className="mx-auto min-h-dvh max-w-4xl px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-[max(2rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:px-8">
      <header className="mb-10 flex flex-wrap items-center justify-between gap-4">
        <Link href="/" className="inline-flex min-h-11 touch-manipulation items-center rounded-sm text-lg font-semibold outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{home('title')}</Link>
        <div className="ml-auto flex items-center gap-4">
          <Link href="/admin" className={linkClass}>{t('back')}</Link>
          <AccountMenu setLocale={setLocale} email={access.user.email} />
        </div>
      </header>
      <h1 className="text-3xl font-medium [overflow-wrap:anywhere]">{business.name}</h1>
      <p className="mt-3 text-sm leading-6 text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{t('subdomain', { subdomain: business.subdomain })}</p>
      <details className="mt-3">
        <summary className="min-h-11 w-fit cursor-pointer rounded-sm py-2 text-sm underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{businessText('editTitle')}</summary>
        <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{businessText('editHelp')}</p>
        <BusinessEditForm key={business.id} businessId={business.id} initialName={business.name} initialSubdomain={business.subdomain} />
      </details>
      <section aria-labelledby="region-title" className="mt-10">
        <h2 id="region-title" className="text-lg font-medium">{regionText('title')}</h2>
        <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{regionText('description')}</p>
        {region ? (
          <RegionForm key={business.id} endpoint={`/api/admin/businesses/${business.id}/region`} namespace="AdminRegion" businessId={business.id} initialJurisdiction={region.region.jurisdiction} initialTimeZone={region.region.timeZone}
            jurisdictions={jurisdictions()} timeZones={Intl.supportedValuesOf('timeZone')} upcomingShifts={region.upcomingShifts} />
        ) : (
          <div className="mt-3 space-y-3">
            <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{regionText('loadError')}</p>
            <a href={reloadPath} className={linkClass}>{t('reload')}</a>
          </div>
        )}
      </section>
      <section aria-labelledby="owner-title" className="mt-10">
        <h2 id="owner-title" className="text-lg font-medium">{ownerText('title')}</h2>
        {ownership && 'owners' in ownership ? (
          <OwnerForm key={business.id} businessId={business.id} owners={ownership.owners} invitation={ownership.invitation} timeZone={region?.region.timeZone ?? 'UTC'} />
        ) : (
          <div className="mt-3 space-y-3">
            <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{ownerText('loadError')}</p>
            <a href={reloadPath} className={linkClass}>{t('reload')}</a>
          </div>
        )}
      </section>
      <section aria-labelledby="modules-title" className="mt-10">
        <h2 id="modules-title" className="text-lg font-medium">{moduleText('title')}</h2>
        <p className="mt-2 mb-3 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{moduleText('description')}</p>
        <ul>
          {moduleSection('scheduling', t('title'), t('description'))}
          {moduleSection('attendance', moduleText('attendanceTitle'), moduleText('attendanceDescription'))}
          {moduleSection('tasks', moduleText('tasksTitle'), moduleText('tasksDescription'))}
        </ul>
      </section>
      <section aria-labelledby="appearance-title" className="mt-10">
        <h2 id="appearance-title" className="text-lg font-medium">{appearance('appearanceTitle')}</h2>
        {branding ? (
          <div className="mt-6 grid gap-10 md:grid-cols-2">
            <LogoSection businessId={business.id} logoUrl={branding.logoUrl} logoOrigin={tenantOrigin.origin} />
            <AccentSection businessId={business.id} accentColor={branding.accentColor} />
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{appearance('loadError')}</p>
            <a href={reloadPath} className={linkClass}>{t('reload')}</a>
          </div>
        )}
      </section>
    </main>
  );
}

async function AccentSection({ businessId, accentColor }: { businessId: string; accentColor: string | null }) {
  const t = await getTranslations('AdminAccent');
  return (
    <section aria-labelledby="accent-title">
      <h3 id="accent-title" className="text-lg font-medium">{t('title')}</h3>
      <p className="mt-3 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('description')}</p>
      <AccentForm key={businessId} businessId={businessId} initialAccent={accentColor} />
    </section>
  );
}

async function LogoSection({ businessId, logoUrl, logoOrigin }: { businessId: string; logoUrl: string | null; logoOrigin: string }) {
  const t = await getTranslations('AdminAccent');
  return (
    <section aria-labelledby="logo-title">
      <h3 id="logo-title" className="text-lg font-medium">{t('logoTitle')}</h3>
      <p className="mt-3 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('logoDescription')}</p>
      <LogoForm key={businessId} endpoint={`/api/admin/businesses/${businessId}/logo`} namespace="AdminAccent" businessId={businessId} initialLogoUrl={logoUrl} logoOrigin={logoOrigin} />
    </section>
  );
}
