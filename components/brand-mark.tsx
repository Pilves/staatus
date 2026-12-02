import { cache } from 'react';
import { eq } from 'drizzle-orm';
import { getTranslations } from 'next-intl/server';
import { db } from '@/db/client';
import { business } from '@/db/schema';
import { getRequestTenantContext } from '@/lib/tenant/context';

/**
 * The header mark: the tenant's logo when it has one, the platform wordmark
 * otherwise (§2.3). Resolved from the request host, never from a prop, so no
 * caller can render one tenant's logo on another's page.
 */
const tenantLogo = cache(async () => {
  const context = await getRequestTenantContext();
  if (context.kind !== 'tenant') return null;
  // `business` has no RLS (tenant root) and the host already named this tenant.
  const [row] = await db.select({ name: business.name, logoUrl: business.logoUrl })
    .from(business).where(eq(business.id, context.businessId)).limit(1);
  return row?.logoUrl ? { name: row.name, logoUrl: row.logoUrl } : null;
});

export async function BrandMark() {
  const logo = await tenantLogo();
  if (!logo) {
    const t = await getTranslations('HomePage');
    return <>{t('title')}</>;
  }
  return (
    // Served by our own immutable route at its natural size; the optimizer
    // would add a fetch hop and a second cache for one small header asset.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo.logoUrl} alt={logo.name} className="h-8 w-auto max-w-44 object-contain" />
  );
}
