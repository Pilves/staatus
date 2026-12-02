import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { NextRequest } from 'next/server';
import { db, withTenantContext } from '../../db/client';
import { employee, employeeLocation, user, userLocations } from '../../db/schema/index';
import { authorizeIdentity, authorizeRequest } from './access';
import { resolveApiToken, type ApiScope } from './api-token';
import { oncePerRender } from './render-scope';
import { requestIdentity } from './session';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import type { Tx } from '../../db/tx';

export type OwnerRequest = {
  headers: Pick<Headers, 'get'>;
  cookies: Pick<NextRequest['cookies'], 'get'>;
};

export type OwnerAccessError = 'not_found' | 'unauthorized' | 'forbidden';

export type TenantStaffAccess = {
  businessId: string;
  userId: string;
  role: 'owner' | 'location_manager';
  /** `'all'` for an owner (§3.6 gives them every location); otherwise a non-empty id list. */
  locationIds: string[] | 'all';
  /**
   * Set only when a bearer API token resolved this access: the
   * token's id, for the per-token rate limit and the call log, and the scopes
   * it holds. Absent for a session, which holds every scope.
   */
  tokenId?: string;
  scopes?: readonly ApiScope[];
};

/** Requests `apiAccess` resolved from a bearer token, keyed by identity of the request object. */
const resolvedByBearer = new WeakMap<object, TenantStaffAccess>();

/**
 * Staff authority for one tenant host (§3.6). The actual host is reparsed
 * and the membership rechecked on every call, so a spoofed tenant header or a
 * revoked role cannot reach tenant data. The one exception is a page render's
 * own request, which reads this once per render (ADR 0067).
 *
 * An owner bypasses `user_locations` and holds every location implicitly. A
 * location manager holds exactly the rows assigned to them; none means they
 * manage nothing, which is `forbidden` rather than an empty schedule — an
 * unscoped manager must not read the tenant. Employees and platform admins are
 * refused here: the employee surface is `employeeAccess` (§3.8).
 */
export async function tenantStaffAccess(
  request: OwnerRequest,
): Promise<TenantStaffAccess | { error: OwnerAccessError }> {
  // Bearer branch: a request `apiAccess` already resolved from an
  // API token keeps that answer for every operation it calls. Nothing but
  // `apiAccess` writes this map, and only `app/api/v1/**` calls `apiAccess`,
  // so every other route stays cookie-only.
  const bearer = resolvedByBearer.get(request);
  if (bearer) return bearer;
  return oncePerRender(request, 'staff', () => sessionStaffAccess(request));
}

async function sessionStaffAccess(
  request: OwnerRequest,
): Promise<TenantStaffAccess | { error: OwnerAccessError }> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant') return { error: 'not_found' };
  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) return { error: 'not_found' };

  const identity = await requestIdentity(request);
  if (!identity) return { error: 'unauthorized' };
  return staffAuthority(identity, businessId, (who, tenant) => authorizeRequest(request, who, tenant));
}

/**
 * Bearer-capable entry for the operations API (`app/api/v1/**`, later
 * `/api/mcp`). An `Authorization: Bearer olek_…` header is tried first; a
 * request without one falls back to the session cookie, so the product's own
 * surfaces can call the same routes. The token is looked up under the tenant
 * the host resolved to, so a token of another business is `unauthorized`
 * here exactly as a foreign cookie would be, and the issuer's authority is
 * then computed as it would be for their session — a demoted or removed
 * issuer's token dies with them. What comes back carries `tokenId` and
 * `scopes`; the catalog refuses an operation the scopes do not cover.
 */
export async function apiAccess(
  request: OwnerRequest,
): Promise<TenantStaffAccess | { error: OwnerAccessError }> {
  const header = request.headers.get('authorization');
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  if (!match) return tenantStaffAccess(request);

  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant') return { error: 'not_found' };
  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) return { error: 'not_found' };

  const token = await resolveApiToken(businessId, match[1]);
  if (!token) return { error: 'unauthorized' };
  const [issuer] = await db
    .select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin })
    .from(user)
    .where(eq(user.id, token.userId))
    .limit(1);
  if (!issuer) return { error: 'unauthorized' };

  const authority = await staffAuthority(issuer, businessId, authorizeIdentity);
  if ('error' in authority) return authority;
  const access: TenantStaffAccess = { ...authority, tokenId: token.id, scopes: token.scopes };
  resolvedByBearer.set(request, access);
  return access;
}

/**
 * The staff authority a user holds in one business now, with no request to
 * read it from: a monthly message's author at each send.
 */
export async function userStaffAuthority(
  userId: string,
  businessId: string,
): Promise<TenantStaffAccess | { error: OwnerAccessError }> {
  const [identity] = await db
    .select({ id: user.id, isPlatformAdmin: user.isPlatformAdmin })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return identity ? staffAuthority(identity, businessId, authorizeIdentity) : { error: 'unauthorized' };
}

/** The staff authority one signed-in identity holds in one business — the same computation for a session and for a token's issuer. */
async function staffAuthority(
  identity: { id: string; isPlatformAdmin: boolean },
  businessId: string,
  authorize: typeof authorizeIdentity,
): Promise<TenantStaffAccess | { error: OwnerAccessError }> {
  if (identity.isPlatformAdmin) return { error: 'forbidden' };

  const access = await authorize(identity, { kind: 'tenant', businessId });
  if (!access || access.kind !== 'tenant') return { error: 'forbidden' };
  if (access.role === 'owner') {
    return { businessId, userId: identity.id, role: 'owner', locationIds: 'all' };
  }
  if (access.role !== 'location_manager') return { error: 'forbidden' };

  const assigned = await withTenantContext(businessId, (tx) =>
    tx
      .select({ locationId: userLocations.locationId })
      .from(userLocations)
      .where(and(eq(userLocations.userId, identity.id), eq(userLocations.businessId, businessId))),
  );
  if (assigned.length === 0) return { error: 'forbidden' };

  return {
    businessId,
    userId: identity.id,
    role: 'location_manager',
    locationIds: assigned.map((row) => row.locationId),
  };
}

/**
 * Narrows a `location_id` column to what the caller manages. `undefined` for an
 * owner, which `and` drops — the one predicate every scoped list uses, so a
 * new list cannot invent its own and get it subtly wrong.
 */
export function locationScope(access: TenantStaffAccess, column: PgColumn): SQL | undefined {
  return access.locationIds === 'all' ? undefined : inArray(column, access.locationIds);
}

/**
 * The same narrowing for a statement written in raw SQL, where the column is a
 * join alias the query builder never sees. It answers `true` for an owner
 * rather than nothing: a hand-written `where` cannot drop a fragment the way
 * `and` drops `undefined`, and a helper that could return nothing there would
 * be one edit away from a statement with no predicate at all.
 */
export function locationScopeSql(access: Pick<TenantStaffAccess, 'locationIds'>, column: SQL): SQL {
  return access.locationIds === 'all'
    ? sql`true`
    : sql`${column} = any(${sql.param(access.locationIds)}::uuid[])`;
}

/**
 * The same narrowing for a list keyed by an employee rather than a location:
 * `employee_location` is the only link between the two, so the people a manager
 * may see are the ones placed at a location they hold. `undefined` for an
 * owner, which `and` drops.
 *
 * Raw SQL and not a subquery builder: the predicate goes into statements that
 * are themselves raw, and `exists` keeps it a semi-join rather than a list of
 * ids that grows with the roster.
 */
export function employeeScope(access: TenantStaffAccess, column: PgColumn): SQL | undefined {
  if (access.locationIds === 'all') return undefined;
  return sql`exists (
    select 1 from public.employee_location el
    where el.employee_id = ${column}
      and el.business_id = ${access.businessId}
      and el.location_id = any(${sql.param(access.locationIds)}::uuid[])
  )`;
}

/**
 * Whether the caller may act on one named location. A list filters; an
 * operation that names a single id refuses it with `forbidden` instead, so a
 * manager learns the request was denied rather than that the row vanished.
 */
export function inLocationScope(access: TenantStaffAccess, locationId: string): boolean {
  return access.locationIds === 'all' || access.locationIds.includes(locationId);
}

// The employee must belong to this tenant and not be erased (§2.5: an erased
// person is no longer schedulable, invitable or editable), checked inside the
// write transaction so the answer cannot be given against another business.
// `for('update')` holds the row through the caller's transaction so a
// concurrent erasure cannot commit between this check and the write that
// follows it.
export async function ownsEmployee(tx: Tx, businessId: string, employeeId: string) {
  const [found] = await tx.select({ id: employee.id }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId), isNull(employee.erasedAt)))
    .for('update');
  return Boolean(found);
}

/**
 * The same tenancy check for a *read* that must keep working after erasure.
 *
 * §2.5 retains the record, and the person page stays reachable from the People
 * list to show it read-only — so a read cannot answer `not_found` for an erased
 * row. It deliberately does not delegate to `ownsEmployee`: that one excludes
 * erased rows, and takes `for('update')`, which a read has no business holding.
 * Writes keep using `ownsEmployee`; this is only for surfaces that display the
 * retained record.
 */
async function existsInTenant(tx: Tx, businessId: string, employeeId: string) {
  const [found] = await tx.select({ id: employee.id }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));
  return Boolean(found);
}

/**
 * The same check for a caller who may be a location manager: an employee is
 * theirs when `employee_location` puts them at a location the manager holds.
 * There is no location column on the employee, so the link table is the scope
 * — an employee assigned nowhere is nobody's but the owner's. Every operation
 * that names one employee goes through this, reads and writes alike.
 */
export async function readableEmployee(
  tx: Tx, access: TenantStaffAccess, employeeId: string,
): Promise<'ok' | 'not_found' | 'forbidden'> {
  if (!await ownsEmployee(tx, access.businessId, employeeId)) return 'not_found';
  if (access.locationIds === 'all') return 'ok';
  const [link] = await tx.select({ locationId: employeeLocation.locationId }).from(employeeLocation)
    .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, access.businessId),
      inArray(employeeLocation.locationId, access.locationIds)));
  return link ? 'ok' : 'forbidden';
}

/**
 * `readableEmployee` for a display read that must survive erasure (§2.5).
 *
 * Erasure drops the `employee_location` links, so the location scope below
 * cannot be asked of an erased row: an owner reads the retained record, and a
 * location manager is refused because the person is on none of their
 * locations — which is what the links now say. It answers `'error'` only when
 * the id is not this tenant's at all.
 */
export async function readableRetainedEmployee(
  tx: Tx, access: TenantStaffAccess, employeeId: string,
): Promise<'ok' | 'not_found' | 'forbidden'> {
  if (!await existsInTenant(tx, access.businessId, employeeId)) return 'not_found';
  if (access.locationIds === 'all') return 'ok';
  const [link] = await tx.select({ locationId: employeeLocation.locationId }).from(employeeLocation)
    .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, access.businessId),
      inArray(employeeLocation.locationId, access.locationIds)));
  return link ? 'ok' : 'forbidden';
}
