import { and, eq, isNull } from 'drizzle-orm';
import { db, withTenantContext } from '../../db/client';
import { employee, user } from '../../db/schema';
import { authorizeIdentity, authorizeRequest } from './access';
import { resolveAgentToken, type AgentScope } from './agent-token';
import { oncePerRender } from './render-scope';
import { requestIdentity } from './session';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import type { OwnerAccessError, OwnerRequest } from './owner-access';

export type EmployeeAccessError = OwnerAccessError;

export type EmployeeIdentity = { businessId: string; employeeId: string; userId: string };

/** An employee acting through one of their connected AI apps (ADR 0069). */
export type EmployeeAgentIdentity = EmployeeIdentity & { grantId: string; scopes: readonly AgentScope[] };

/** Requests `employeeAgentAccess` resolved from a bearer token, keyed by identity of the request object. */
const resolvedByBearer = new WeakMap<object, EmployeeAgentIdentity>();

/**
 * Employee authority for one tenant host (§3.8). Same shape as `ownerAccess`:
 * the actual host is reparsed and the session revalidated on every call, so a
 * spoofed tenant header or a revoked session cannot reach tenant data. The one
 * exception is a page render's own request, which reads this once per render
 * (ADR 0067).
 *
 * The authority is the `employee.user_id` link, not the membership role: a
 * signed-in member with no employee row in this tenant has no shifts of their
 * own and is refused rather than shown an empty portal.
 */
export async function employeeAccess(
  request: OwnerRequest,
): Promise<EmployeeIdentity | { error: EmployeeAccessError }> {
  // Bearer branch: a request `employeeAgentAccess` already resolved from an
  // agent token keeps that answer for every operation it calls. Nothing but
  // `employeeAgentAccess` writes this map, and only `/api/mcp/me` calls it,
  // so every employee route stays cookie-only.
  const bearer = resolvedByBearer.get(request);
  if (bearer) return bearer;
  return oncePerRender(request, 'employee', () => readEmployeeAccess(request));
}

async function readEmployeeAccess(
  request: OwnerRequest,
): Promise<EmployeeIdentity | { error: EmployeeAccessError }> {
  const businessId = await hostBusinessId(request);
  if (!businessId) return { error: 'not_found' };

  const identity = await requestIdentity(request);
  if (!identity) return { error: 'unauthorized' };

  // Rejects platform admins and anyone without a membership in this tenant.
  const access = await authorizeRequest(request, identity, { kind: 'tenant', businessId });
  if (!access || access.kind !== 'tenant') return { error: 'forbidden' };
  return linkedEmployee(businessId, identity.id);
}

/**
 * The employee authority behind `Authorization: Bearer olek_agent_…` on a
 * tenant host. The token is looked up under the tenant the host resolved to,
 * so another business's token is `unauthorized` here as a foreign cookie
 * would be; then the person's authority is computed exactly as for their
 * session — membership, not left, an unerased linked employee row — so a
 * grant never outlives what its holder may do now.
 */
export async function employeeAgentAccess(
  request: OwnerRequest,
): Promise<EmployeeAgentIdentity | { error: EmployeeAccessError }> {
  const header = request.headers.get('authorization');
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  if (!match) return { error: 'unauthorized' };
  const businessId = await hostBusinessId(request);
  if (!businessId) return { error: 'not_found' };

  const grant = await resolveAgentToken(businessId, match[1]);
  if (!grant) return { error: 'unauthorized' };
  const [holder] = await db
    .select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin })
    .from(user)
    .where(eq(user.id, grant.userId))
    .limit(1);
  // A holder who left, lost the membership or was erased answers as a dead
  // token does, as `/api/mcp` answers for an issuer who lost their role.
  if (!holder || !await authorizeIdentity(holder, { kind: 'tenant', businessId })) return { error: 'unauthorized' };

  const linked = await linkedEmployee(businessId, holder.id);
  if ('error' in linked) return { error: 'unauthorized' };
  const access = { ...linked, grantId: grant.grantId, scopes: grant.scopes };
  resolvedByBearer.set(request, access);
  return access;
}

/** The business the actual host names, or null off a tenant host. */
export async function hostBusinessId(request: OwnerRequest): Promise<string | null> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  return host.kind === 'tenant' ? resolveBusinessId(host.subdomain) : null;
}

async function linkedEmployee(
  businessId: string,
  userId: string,
): Promise<EmployeeIdentity | { error: EmployeeAccessError }> {
  // Erasure severs `user_id` (§2.5); the erasedAt check is defence in depth
  // for a row whose link survived an incomplete or legacy erasure.
  const [row] = await withTenantContext(businessId, (tx) =>
    tx
      .select({ id: employee.id })
      .from(employee)
      .where(and(eq(employee.userId, userId), eq(employee.businessId, businessId), isNull(employee.erasedAt)))
      .limit(1),
  );
  if (!row) return { error: 'forbidden' };

  return { businessId, employeeId: row.id, userId };
}
