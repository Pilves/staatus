import { asc, count, eq, and, inArray, sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import type { Tx } from '../../db/tx';
import { location, role, roleLocation, employeeRole } from '../../db/schema/index';
import { tenantStaffAccess } from '../auth/tenant-access';
import { z } from 'zod';
import { roleInput, uuidPattern } from './input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../auth/owner-access';

/** `locationIds` empty means every location, including ones added later. */
export type RoleSummary = { id: string; name: string; locationIds: string[] };
type RoleError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'name_taken' | 'referenced' | 'unknown_location';

const columns = { id: role.id, name: role.name };

// The advisory lock covers inserts as well as existing rows: row locks alone
// cannot order a concurrent first/new role against a reorder.
export async function lockRoleOrder(tx: Tx, businessId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('role-order:' || ${businessId}, 0))`);
  // FK checks for new shifts take KEY SHARE after locking an employee.
  // NO KEY UPDATE serializes order writers without blocking those FK checks.
  return tx.select({ id: role.id, position: role.position }).from(role)
    .where(eq(role.businessId, businessId)).orderBy(asc(role.id)).for('no key update');
}

// The role's rate is payroll's (`setPayRate`, ADR 0044), not a field here.
const ownerRoleInput = roleInput.extend({
  // Where the role is worked; empty is every location. Absent leaves the stored set alone.
  locationIds: z.array(z.string().regex(uuidPattern)).max(500).transform((ids) => [...new Set(ids)]).optional(),
}).strict();

/**
 * Replaces the role's locations. Ids are checked against this business inside
 * the write transaction, so another tenant's location is refused, not linked.
 */
async function writeLocations(tx: Tx, businessId: string, roleId: string, locationIds: string[]): Promise<'unknown_location' | null> {
  if (locationIds.length) {
    const found = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.businessId, businessId), inArray(location.id, locationIds)));
    if (found.length !== locationIds.length) return 'unknown_location';
  }
  await tx.delete(roleLocation).where(and(eq(roleLocation.roleId, roleId), eq(roleLocation.businessId, businessId)));
  if (locationIds.length) await tx.insert(roleLocation).values(locationIds.map((locationId) => ({ businessId, roleId, locationId })));
  return null;
}

/** Rolls the transaction back when the locations were refused, so a half-saved role is never left behind. */
class LocationRefused extends Error {}

/**
 * The `role_business_id_name_uq` unique violation, by SQLSTATE and index name —
 * never a match on the driver's message text. Drizzle wraps the driver's error
 * in one of its own, so the chain is walked exactly as `db/tx.ts` walks it for
 * the overlap guard; the index name is then compared, scoping the catch to this
 * one uniqueness rule rather than to any `23505`.
 */
function isRoleNameConflict(error: unknown): boolean {
  let cursor: unknown = error;
  while (typeof cursor === 'object' && cursor !== null) {
    if ((cursor as { code?: unknown }).code === '23505'
      && (cursor as { constraint?: unknown }).constraint === 'role_business_id_name_uq') return true;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Job functions are business-wide, so there is nothing to scope by location —
 * a role's `locationIds` say where it is worked, not who may read it — but a manager cannot configure staffing targets without reading them, so the
 * list is scheduling access (§3.6). Creating, renaming and deleting a role
 * stays with the owner.
 */
export async function listRoles(request: OwnerRequest): Promise<{ roles: RoleSummary[] } | { error: RoleError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  const { rows, links } = await withTenantContext(access.businessId, async (tx) => ({
    rows: await tx.select(columns).from(role)
      .where(eq(role.businessId, access.businessId))
      .orderBy(asc(role.position), sql`lower(${role.name})`, asc(role.name), asc(role.id)),
    links: await tx.select({ roleId: roleLocation.roleId, locationId: roleLocation.locationId }).from(roleLocation)
      .where(eq(roleLocation.businessId, access.businessId)),
  }));
  return { roles: rows.map((row) => ({ ...row, locationIds: links.filter((link) => link.roleId === row.id).map((link) => link.locationId) })) };
}

export async function createRole(request: OwnerRequest, input: unknown): Promise<{ role: RoleSummary } | { error: RoleError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = ownerRoleInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const locationIds = parsed.data.locationIds ?? [];
  try {
    // Role names are unique per business; the unique index decides, not a prior read.
    const created = await withTenantContext(access.businessId, async (tx) => {
      const ordered = await lockRoleOrder(tx, access.businessId);
      const [row] = await tx.insert(role)
        .values({ businessId: access.businessId, name: parsed.data.name, position: ordered.length ? Math.max(...ordered.map(r => r.position)) + 1 : 0 })
        .onConflictDoNothing({ target: [role.businessId, role.name] })
        .returning(columns);
      if (row && await writeLocations(tx, access.businessId, row.id, locationIds)) throw new LocationRefused();
      return row;
    });
    return created ? { role: { ...created, locationIds } } : { error: 'name_taken' };
  } catch (error) {
    if (error instanceof LocationRefused) return { error: 'unknown_location' };
    throw error;
  }
}

/** One complete owner-supplied permutation; stale or foreign ids are refused. */
export async function reorderRoles(request: OwnerRequest, input: unknown): Promise<{ ok: true } | { error: RoleError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = z.object({ roleIds: z.array(z.string().regex(uuidPattern)).max(500) }).strict().safeParse(input);
  if (!parsed.success || new Set(parsed.data.roleIds).size !== parsed.data.roleIds.length) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async tx => {
    const existing = await lockRoleOrder(tx, access.businessId);
    const ids = new Set(existing.map(row => row.id));
    if (ids.size !== parsed.data.roleIds.length || parsed.data.roleIds.some(id => !ids.has(id))) return { error: 'invalid_request' as const };
    for (const [position, id] of parsed.data.roleIds.entries())
      await tx.update(role).set({ position }).where(and(eq(role.businessId, access.businessId), eq(role.id, id)));
    return { ok: true as const };
  });
}

export async function updateRole(request: OwnerRequest, roleId: string, input: unknown): Promise<{ role: RoleSummary } | { error: RoleError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(roleId)) return { error: 'invalid_id' };
  const parsed = ownerRoleInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const { locationIds } = parsed.data;
  try {
    const updated = await withTenantContext(access.businessId, async (tx) => {
      const [row] = await tx.update(role)
        .set({ name: parsed.data.name })
        .where(and(eq(role.id, roleId), eq(role.businessId, access.businessId)))
        .returning(columns);
      if (!row) return null;
      if (locationIds !== undefined) {
        if (await writeLocations(tx, access.businessId, row.id, locationIds)) throw new LocationRefused();
        return { ...row, locationIds };
      }
      const links = await tx.select({ id: roleLocation.locationId }).from(roleLocation)
        .where(and(eq(roleLocation.roleId, row.id), eq(roleLocation.businessId, access.businessId)));
      return { ...row, locationIds: links.map((link) => link.id) };
    });
    return updated ? { role: updated } : { error: 'not_found' };
  } catch (error) {
    if (error instanceof LocationRefused) return { error: 'unknown_location' };
    if (isRoleNameConflict(error)) return { error: 'name_taken' };
    throw error;
  }
}

export async function removeRole(request: OwnerRequest, roleId: string, staffingRoleReferences: (tx: Tx, businessId: string, roleId: string) => Promise<{ targets: number; overrides: number; shifts: number; rates: number }>): Promise<{ ok: true } | { error: RoleError; counts?: { employees: number; targets: number; overrides: number; shifts: number; rates: number } }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(roleId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const ordered = await lockRoleOrder(tx, access.businessId);
    // Serialize new scheduling references against the reference check and delete.
    const [locked] = await tx.select({ id: role.id }).from(role)
      .where(and(eq(role.id, roleId), eq(role.businessId, access.businessId))).for('update');
    if (!locked) return { error: 'not_found' as const };
    // Preserve employee links and all scheduling and pay history.
    const [empRef, targetRef] = await Promise.all([
      tx.select({ n: count() }).from(employeeRole).where(eq(employeeRole.roleId, roleId)),
      staffingRoleReferences(tx, access.businessId, roleId),
    ]);
    const employees = empRef[0]?.n ?? 0;
    const counts = { employees, ...targetRef };
    if (Object.values(counts).some(n => n > 0)) return { error: 'referenced' as const, counts };

    const [deleted] = await tx.delete(role)
      .where(and(eq(role.id, roleId), eq(role.businessId, access.businessId)))
      .returning({ id: role.id });
    if (!deleted) return { error: 'not_found' as const };
    const remaining = ordered.filter(row => row.id !== roleId).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    for (const [position, row] of remaining.entries())
      await tx.update(role).set({ position }).where(and(eq(role.businessId, access.businessId), eq(role.id, row.id)));
    return { ok: true as const };
  });
}
