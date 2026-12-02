import { and, eq, sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { membership } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { leftBy } from '../people/left';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import { oncePerRender, type RenderRequest } from './render-scope';

export type AuthHost = { kind: 'admin' } | { kind: 'tenant'; businessId: string };
type Identity = { id: string; isPlatformAdmin: boolean };

export async function resolveAuthHost(request: Request): Promise<AuthHost | null> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind === 'admin') return { kind: 'admin' };
  if (host.kind !== 'tenant') return null;

  const businessId = await resolveBusinessId(host.subdomain);
  return businessId ? { kind: 'tenant', businessId } : null;
}

export async function authorizeIdentity(identity: Identity, host: AuthHost, parent?: Tx) {
  if (host.kind === 'admin') return identity.isPlatformAdmin ? host : null;
  if (identity.isPlatformAdmin) return null;

  // Leaving ends the person's access to this business from their left date
  // (ADR 0061); the login and its other businesses are untouched.
  const [member] = await withTenantContext(host.businessId, (tx) =>
    tx.select({ role: membership.role })
      .from(membership)
      .where(and(
        eq(membership.userId, identity.id), eq(membership.businessId, host.businessId),
        sql`not exists (select 1 from public.employee e
          where e.user_id = ${membership.userId} and e.business_id = ${membership.businessId} and ${leftBy('e', sql`now()`)})`,
      ))
      .limit(1),
    parent,
  );

  return member ? { ...host, role: member.role } : null;
}

/** `authorizeIdentity` for `request`'s own identity and host, read once when it belongs to a render. */
export function authorizeRequest(request: RenderRequest, identity: Identity, host: AuthHost) {
  const where = host.kind === 'admin' ? 'admin' : host.businessId;
  return oncePerRender(request, `member:${identity.id}:${where}`, () => authorizeIdentity(identity, host));
}
