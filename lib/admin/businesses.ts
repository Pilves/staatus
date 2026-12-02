import { and, asc, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { db, withTenantContext } from '../../db/client';
import { business, membership } from '../../db/schema';
import { authorizeIdentity } from '../auth/access';
import { sessionCookieName } from '../auth/http';
import { validateSession } from '../auth/session';
import { uuidPattern } from '../people/input';
import { moduleIds } from '../modules/catalog';
import { moduleAvailable } from '../modules/availability';
import { parseHost } from '../tenant/host';
import { invalidateSubdomain, resolveBusinessId } from '../tenant/resolver';
import { validateBusinessInput } from './input';

export type AdminRequest = {
  headers: Pick<Headers, 'get'>;
  cookies: Pick<NextRequest['cookies'], 'get'>;
};

export type BusinessSummary = { id: string; name: string; subdomain: string };

export async function adminAccessError(request: AdminRequest) {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'admin' && (host.kind !== 'tenant' || !await resolveBusinessId(host.subdomain))) {
    return 'not_found' as const;
  }

  const token = request.cookies.get(sessionCookieName())?.value;
  const identity = token ? await validateSession(token) : null;
  if (!identity) return 'unauthorized' as const;
  if (host.kind !== 'admin' || !await authorizeIdentity(identity, { kind: 'admin' })) {
    return 'forbidden' as const;
  }
  return null;
}

const summaryColumns = { id: business.id, name: business.name, subdomain: business.subdomain };

export async function getAdminBusiness(request: AdminRequest, businessId: string) {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' as const };
  return withTenantContext(businessId, async (tx) => {
    const [tenant] = await tx.select(summaryColumns)
      .from(business).where(eq(business.id, businessId));
    return tenant ? { business: tenant } : { error: 'not_found' as const };
  });
}

export async function listBusinesses(request: AdminRequest): Promise<BusinessSummary[] | null> {
  if (await adminAccessError(request)) return null;
  // The global tenant root has no RLS; current platform authority is checked above.
  return db.select(summaryColumns).from(business).orderBy(asc(business.name), asc(business.id));
}

export type BusinessListItem = BusinessSummary & { hasOwner: boolean; modulesEnabled: number };

// ponytail: one RLS transaction per business for owner status — fine at
// today's tenant count; move to a bypass summary view if the admin list ever
// needs to scale past a few hundred businesses.
export async function listBusinessesWithStatus(request: AdminRequest): Promise<BusinessListItem[] | null> {
  const list = await listBusinesses(request);
  if (!list) return null;
  const modulesEnabled = moduleIds.filter(moduleAvailable).length;
  return Promise.all(list.map(async (item): Promise<BusinessListItem> => {
    const owners = await withTenantContext(item.id, (tx) => tx.select({ userId: membership.userId }).from(membership)
      .where(and(eq(membership.businessId, item.id), eq(membership.role, 'owner'))).limit(1));
    const hasOwner = owners.length > 0;
    return { ...item, hasOwner, modulesEnabled };
  }));
}

export async function createBusiness(request: AdminRequest, input: unknown) {
  const accessError = await adminAccessError(request);
  if (accessError) return { error: accessError };
  const parsed = validateBusinessInput(input);
  if ('error' in parsed) return parsed;

  const [created] = await db.insert(business).values(parsed.data)
    .onConflictDoNothing({ target: business.subdomain })
    .returning(summaryColumns);
  return created ? { business: created } : { error: 'subdomain_taken' as const };
}

export async function updateBusiness(request: AdminRequest, businessId: string, input: unknown) {
  const accessError = await adminAccessError(request);
  if (accessError) return { error: accessError };
  if (!businessId || typeof businessId !== 'string') return { error: 'invalid_business_id' as const };

  const parsed = validateBusinessInput(input);
  if ('error' in parsed) return parsed;

  // Read the old subdomain before any write so we know what to invalidate.
  const [existing] = await db.select(summaryColumns).from(business).where(eq(business.id, businessId));
  if (!existing) return { error: 'not_found' as const };

  const oldSubdomain = existing.subdomain;
  let updated: BusinessSummary | undefined;
  try {
    const [row] = await db.update(business)
      .set({ name: parsed.data.name, subdomain: parsed.data.subdomain })
      .where(eq(business.id, businessId))
      .returning(summaryColumns);
    updated = row;
  } finally {
    // Invalidate both old and new (even on failure: a partial write leaves the
    // cache stale for up to 60 s, which is the exact production bug this guards).
    invalidateSubdomain(oldSubdomain);
    if (parsed.data.subdomain !== oldSubdomain) invalidateSubdomain(parsed.data.subdomain);
  }

  if (!updated) return { error: 'subdomain_taken' as const };
  return { business: updated };
}
