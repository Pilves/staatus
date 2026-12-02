import { cache } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { business } from '@/db/schema';
import { parseHost } from './host';
import { resolveBusinessId } from './resolver';

type RequestTenantContext =
  | { kind: 'tenant'; businessId: string; subdomain: string }
  | { kind: 'admin' };

export const getRequestTenantContext = cache(async (): Promise<RequestTenantContext> => {
  const host = parseHost((await headers()).get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind === 'admin') return { kind: 'admin' };
  if (host.kind !== 'tenant') notFound();

  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) notFound();

  return { kind: 'tenant', businessId, subdomain: host.subdomain };
});

/**
 * Whether the host is the admin's or a known workspace's: the test
 * `getRequestTenantContext` makes, without its 404, for the platform layout's
 * metadata, which must not throw.
 */
export async function isPlatformHost(): Promise<boolean> {
  const host = parseHost((await headers()).get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  return host.kind === 'admin' || (host.kind === 'tenant' && Boolean(await resolveBusinessId(host.subdomain)));
}

// `business` has no RLS (tenant root). `cache` dedupes this per request
// across every caller that needs display fields for the resolved tenant
// (the platform layout's accent, the accept-invitation page's business name),
// so one request makes one query instead of one per caller.
export const getTenantBusiness = cache(async (businessId: string) => {
  const [row] = await db
    .select({ name: business.name, accentColor: business.accentColor, timeZone: business.timeZone })
    .from(business)
    .where(eq(business.id, businessId))
    .limit(1);
  return row ?? null;
});

/**
 * The tenant's zone for next-intl's formatter (`i18n/request.ts`), undefined
 * off a tenant host. Reads the same per-request cache as the platform layout,
 * and unlike `getRequestTenantContext` never 404s: the apex and admin hosts
 * simply have no zone.
 */
export const getRequestTimeZone = cache(async (): Promise<string | undefined> => {
  const host = parseHost((await headers()).get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  const businessId = host.kind === 'tenant' ? await resolveBusinessId(host.subdomain) : null;
  return businessId ? (await getTenantBusiness(businessId))?.timeZone : undefined;
});
