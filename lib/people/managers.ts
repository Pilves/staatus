import { and, asc, desc, eq, inArray, isNull, notExists, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { accessChange, employee, location, membership, ownerInvitation, pushSubscription, user, userLocations } from '../../db/schema/index';
import type { Tx } from '../../db/tx';
import { uuidPattern } from './input';
import { leftBy } from './left';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../auth/owner-access';

/**
 * Who in a business is an owner, a location manager or an employee (§3.6): the
 * access level of one person's account.
 *
 * `tenantStaffAccess` scopes every operation on `user_locations`. This is the
 * surface that writes those rows, and the membership role with them, owners
 * included.
 *
 * The subject is an **employee** and not a bare user: the owner works from the
 * roster, and the account being changed is the one `employee.user_id` links
 * once their invitation is accepted. Someone who has not accepted one
 * has no access level to change, which is `no_account` rather than a silent
 * no-op.
 *
 * Owner-only, through `ownerAccess`: a manager who could assign locations could
 * assign themselves the ones they were not given.
 */

export type AccessLevel = typeof membership.$inferSelect.role;

export type ManagerState = {
  /** The employee id — the row the owner acts on, and what the route names. */
  id: string;
  /** Null until the invitation is accepted; nothing to change before that. */
  userId: string | null;
  /** The membership role; null with no account. */
  role: AccessLevel | null;
  /** The `user_locations` rows; empty unless a location manager. */
  locationIds: string[];
};

export type ManagerError = OwnerAccessError | 'invalid_request' | 'invalid_id'
  | 'no_account' | 'unknown_location' | 'last_owner';

/**
 * The whole desired level. A location manager holds at least one location and
 * nobody else holds any: §3.6 has no "manager of nothing" — a manager with no
 * location is refused the tenant outright — and an owner bypasses
 * `user_locations`, so a row left behind would only disagree with the role.
 *
 * `role` may be left out: a non-empty list then
 * appoints a manager and an empty one makes an employee.
 */
const assignmentInput = z.object({
  role: z.enum(['owner', 'location_manager', 'employee']).optional(),
  locationIds: z.array(z.string().regex(uuidPattern)).max(200)
    .transform((ids) => [...new Set(ids)]),
}).strict()
  .transform(({ role, locationIds }) => ({
    locationIds, role: role ?? (locationIds.length > 0 ? 'location_manager' as const : 'employee' as const),
  }))
  .refine(({ role, locationIds }) => (role === 'location_manager') === (locationIds.length > 0));

/**
 * The manager state of every employee in the tenant, for the roster page. One
 * read rather than one per row: the page already lists the employees and only
 * needs to know which of them can sign in, which are managers, and where.
 */
export async function listManagerStates(
  request: OwnerRequest,
): Promise<{ managers: ManagerState[] } | { error: ManagerError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const rows = await tx
      .select({ id: employee.id, userId: employee.userId, role: membership.role })
      .from(employee)
      .leftJoin(membership, and(
        eq(membership.userId, employee.userId),
        eq(membership.businessId, employee.businessId),
      ))
      // An erased person cannot sign in or hold a role (§2.5); the promotion
      // roster excludes them the same way the scheduling roster does.
      .where(and(eq(employee.businessId, access.businessId), isNull(employee.erasedAt)))
      .orderBy(asc(employee.id));

    const assigned = await tx
      .select({ userId: userLocations.userId, locationId: userLocations.locationId })
      .from(userLocations)
      .where(eq(userLocations.businessId, access.businessId));
    const byUser = new Map<string, string[]>();
    for (const row of assigned) {
      byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.locationId]);
    }

    return {
      managers: rows.map(({ id, userId, role }) => ({
        id,
        userId,
        role: userId ? role : null,
        locationIds: userId ? byUser.get(userId) ?? [] : [],
      })),
    };
  });
}

/** The locations `userId` manages, read under `lockAccess`, so no other change of theirs is in flight. */
async function managedLocations(tx: Tx, businessId: string, userId: string) {
  const rows = await tx.select({ id: userLocations.locationId }).from(userLocations)
    .where(and(eq(userLocations.businessId, businessId), eq(userLocations.userId, userId)));
  return rows.map((row) => row.id);
}

/**
 * Appends one change to `access_change` in the transaction that
 * makes it; a save that changes nothing appends nothing. The subject is the
 * person record or, for someone without one, the login: never both, since
 * erasure unlinks the two (§2.5). Someone changing their own access is left
 * unnamed as the author for the same reason.
 */
async function recordChange(tx: Tx, change: {
  businessId: string;
  subject: { employeeId: string } | { userId: string };
  subjectUserId: string;
  byUserId: string;
  before: { role: AccessLevel; locationIds: string[] };
  after: { role: AccessLevel | null; locationIds: string[] };
}) {
  const previousLocationIds = [...change.before.locationIds].sort();
  const locationIds = [...change.after.locationIds].sort();
  if (change.before.role === change.after.role && previousLocationIds.join() === locationIds.join()) return;
  await tx.insert(accessChange).values({
    businessId: change.businessId,
    ...change.subject,
    changedByUserId: change.byUserId === change.subjectUserId ? null : change.byUserId,
    previousRole: change.before.role,
    role: change.after.role,
    previousLocationIds,
    locationIds,
  });
}

/**
 * Sets one employee's access level: owner, location manager of the listed
 * locations, or employee. Every shape rewrites `user_locations` wholesale
 * rather than patching it, so the rows can never disagree with the role.
 *
 * A business always keeps an owner: demoting one, the caller's own
 * membership included, needs another owner who stays one. Two owners demoting
 * each other or themselves at once must not both see the other still there, so
 * every owner row of the business and the person's own are locked, in one
 * statement and one order, before anything is written, and the count is of rows
 * this transaction holds. A concurrent change to one of them waits for this
 * commit, and one that committed first is re-read by the lock and drops out of
 * the count. The caller's own owner row is among them, so a caller demoted
 * while this request was in flight is refused here rather than acting on the
 * authority `ownerAccess` read before the transaction.
 *
 * Nothing needs to be invalidated afterwards: `tenantStaffAccess` rereads the
 * membership and the scope on every request, so a change is in force on the
 * person's next click.
 */
/**
 * The business's owner rows and `userId`'s own, in one statement and in
 * `user_id` order, so every change to access in one business queues behind the
 * others rather than deadlocking: locking the person afterwards would deadlock
 * against a change that just made them an owner. A row changed while waiting
 * is re-read, so `role` is current. `no key update` leaves inserts that
 * reference membership (`api_token`, `workplace_handoff`) unblocked.
 */
function lockAccess(tx: Tx, businessId: string, userId: string) {
  return tx
    .select({ userId: membership.userId, role: membership.role })
    .from(membership)
    .where(and(eq(membership.businessId, businessId), or(eq(membership.role, 'owner'), eq(membership.userId, userId))))
    .orderBy(asc(membership.userId))
    .for('no key update');
}

/**
 * Records, before `locationId` is removed, the narrower scope each of its
 * managers is left with: the delete cascades their `user_locations`
 * rows, which changes their access like any other save. Takes the owner rows
 * `lockAccess` takes, which every change of access takes first, so none runs
 * between this read and the delete. False when the caller is no longer an
 * owner, as a change of level refuses them.
 */
export async function recordLocationRemoval(tx: Tx, businessId: string, byUserId: string, locationId: string): Promise<boolean> {
  const locked = await lockAccess(tx, businessId, byUserId);
  if (!locked.some((row) => row.userId === byUserId && row.role === 'owner')) return false;
  const holders = await tx.select({ userId: membership.userId, role: membership.role }).from(membership)
    .innerJoin(userLocations, and(eq(userLocations.businessId, membership.businessId), eq(userLocations.userId, membership.userId)))
    .where(and(eq(membership.businessId, businessId), eq(userLocations.locationId, locationId)))
    .orderBy(asc(membership.userId));
  for (const holder of holders) {
    const [person] = await tx.select({ id: employee.id }).from(employee)
      .where(and(eq(employee.businessId, businessId), eq(employee.userId, holder.userId), isNull(employee.erasedAt)))
      .orderBy(asc(employee.id))
      .limit(1);
    const before = await managedLocations(tx, businessId, holder.userId);
    await recordChange(tx, {
      businessId, subject: person ? { employeeId: person.id } : { userId: holder.userId }, subjectUserId: holder.userId, byUserId,
      before: { role: holder.role, locationIds: before }, after: { role: holder.role, locationIds: before.filter((id) => id !== locationId) },
    });
  }
  return true;
}

export async function setManagerLocations(
  request: OwnerRequest,
  employeeId: string,
  input: unknown,
): Promise<{ manager: ManagerState } | { error: ManagerError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = assignmentInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { role, locationIds } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    // Locked, as marking someone as left locks it before it reads their level
    // (ADR 0061): a person who has left has no access to change, and an owner
    // cannot be made of one, so the business always keeps an owner who can sign in.
    const [subject] = await tx
      .select({ userId: employee.userId, erasedAt: employee.erasedAt, leftOn: employee.leftOn, hasLeft: leftBy('employee', sql`now()`) })
      .from(employee)
      .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)))
      .for('update');
    if (!subject || subject.erasedAt || subject.hasLeft || (role === 'owner' && subject.leftOn)) return { error: 'not_found' as ManagerError };
    if (!subject.userId) return { error: 'no_account' as ManagerError };
    const userId = subject.userId;

    const rows = await lockAccess(tx, access.businessId, userId);
    const owners = rows.filter((row) => row.role === 'owner');
    if (!owners.some((owner) => owner.userId === access.userId)) return { error: 'forbidden' as ManagerError };

    const member = rows.find((row) => row.userId === userId);
    if (!member) return { error: 'not_found' as ManagerError };
    if (member.role === 'owner' && role !== 'owner' && !owners.some((owner) => owner.userId !== userId)) {
      return { error: 'last_owner' as ManagerError };
    }

    // Read in the write transaction: the ids come from the body, so this is
    // what keeps another tenant's location out of this tenant's scope.
    if (locationIds.length > 0) {
      const found = await tx.select({ id: location.id }).from(location)
        .where(and(eq(location.businessId, access.businessId), inArray(location.id, locationIds)));
      if (found.length !== locationIds.length) return { error: 'unknown_location' as ManagerError };
    }

    const previousLocationIds = await managedLocations(tx, access.businessId, userId);
    await tx.update(membership)
      .set({ role })
      .where(and(eq(membership.userId, userId), eq(membership.businessId, access.businessId)));
    await tx.delete(userLocations)
      .where(and(eq(userLocations.userId, userId), eq(userLocations.businessId, access.businessId)));
    if (locationIds.length > 0) {
      await tx.insert(userLocations).values(
        locationIds.map((locationId) => ({ businessId: access.businessId, userId, locationId })),
      );
    }
    await recordChange(tx, {
      businessId: access.businessId, subject: { employeeId }, subjectUserId: userId, byUserId: access.userId,
      before: { role: member.role, locationIds: previousLocationIds }, after: { role, locationIds },
    });

    return { manager: { id: employeeId, userId, role, locationIds } };
  });
}

/**
 * One recorded change of a person's access. `changedBy` is null
 * when they changed their own; otherwise the author's person record in this
 * business, or their login address if they have none (an owner who never
 * added themselves, or whose record was erased).
 */
export type AccessChange = {
  id: string;
  changedAt: string;
  changedBy: { firstName: string; lastName: string } | { email: string } | null;
  previousRole: AccessLevel;
  role: AccessLevel | null;
  previousLocationIds: string[];
  locationIds: string[];
};

/**
 * A person's access history, newest first. Owner-only, like changing it. An
 * erased person keeps theirs: the rows name the record, which stays (§2.5).
 */
export async function listAccessChanges(
  request: OwnerRequest,
  employeeId: string,
): Promise<{ changes: AccessChange[] } | { error: ManagerError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const rows = await tx.select({
      id: accessChange.id, changedAt: accessChange.changedAt, changedByUserId: accessChange.changedByUserId, email: user.email,
      previousRole: accessChange.previousRole, role: accessChange.role,
      previousLocationIds: accessChange.previousLocationIds, locationIds: accessChange.locationIds,
    })
      .from(accessChange)
      .leftJoin(user, eq(user.id, accessChange.changedByUserId))
      .where(and(eq(accessChange.businessId, access.businessId), eq(accessChange.employeeId, employeeId)))
      .orderBy(desc(accessChange.changedAt), desc(accessChange.id));

    // Read apart rather than joined: nothing stops two records sharing a login.
    const authors = [...new Set(rows.flatMap((row) => row.changedByUserId ? [row.changedByUserId] : []))];
    const people = authors.length === 0 ? [] : await tx
      .select({ userId: employee.userId, firstName: employee.firstName, lastName: employee.lastName })
      .from(employee)
      .where(and(eq(employee.businessId, access.businessId), inArray(employee.userId, authors), isNull(employee.erasedAt)))
      .orderBy(asc(employee.id));
    const named = new Map<string, { firstName: string; lastName: string }>();
    for (const person of people) {
      if (person.userId && !named.has(person.userId)) named.set(person.userId, { firstName: person.firstName, lastName: person.lastName });
    }

    return {
      changes: rows.map(({ changedByUserId, email, changedAt, ...row }) => ({
        ...row,
        changedAt: changedAt.toISOString(),
        changedBy: !changedByUserId ? null : named.get(changedByUserId) ?? { email: email ?? '' },
      })),
    };
  });
}

/**
 * Someone who can sign in to the business but has no person record in it:
 *an owner who never added themselves, or anyone whose record was
 * erased, which unlinks the login (§2.5) and leaves the membership in place.
 * People cannot show them, so the owner sees them listed apart.
 */
export type AccessHolder = { userId: string; email: string; role: AccessLevel; locationIds: string[] };

/** No record in the business linked to `membership.user_id` that is not erased. */
const withoutPerson = (tx: Tx, businessId: string) => notExists(tx.select({ id: employee.id }).from(employee)
  .where(and(eq(employee.businessId, businessId), eq(employee.userId, membership.userId), isNull(employee.erasedAt))));

export async function listAccessWithoutPerson(request: OwnerRequest): Promise<{ holders: AccessHolder[] } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const rows = await tx.select({ userId: membership.userId, email: user.email, role: membership.role })
      .from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(and(eq(membership.businessId, access.businessId), withoutPerson(tx, access.businessId)))
      .orderBy(asc(user.email));
    const scopes = await tx.select({ userId: userLocations.userId, locationId: userLocations.locationId })
      .from(userLocations).where(eq(userLocations.businessId, access.businessId));
    return {
      holders: rows.map((row) => ({
        ...row, locationIds: scopes.filter((scope) => scope.userId === row.userId).map((scope) => scope.locationId),
      })),
    };
  });
}

/**
 * Ends one such holder's access to the business: their membership and the
 * locations they manage go, and with the membership their API tokens and
 * workplace hand-offs (cascades). So do a pending owner invitation to their
 * address, which would make them an owner again, and their push devices in
 * this business, which would keep receiving its events. Owner-only, and only for someone
 * `listAccessWithoutPerson` lists; anyone with a person record changes level
 * on their page. The last owner stays, by the same locked count as a change of
 * level (`setManagerLocations`), the caller removing themselves included.
 * Access is reread on every request, so it ends on their next one.
 */
export async function removeAccess(request: OwnerRequest, userId: string): Promise<{ ok: true } | { error: ManagerError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(userId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const rows = await lockAccess(tx, access.businessId, userId);
    const owners = rows.filter((row) => row.role === 'owner');
    if (!owners.some((owner) => owner.userId === access.userId)) return { error: 'forbidden' as ManagerError };
    const [holder] = await tx.select({ role: membership.role }).from(membership)
      .where(and(eq(membership.businessId, access.businessId), eq(membership.userId, userId), withoutPerson(tx, access.businessId)));
    if (!holder) return { error: 'not_found' as ManagerError };
    if (holder.role === 'owner' && !owners.some((owner) => owner.userId !== userId)) return { error: 'last_owner' as ManagerError };

    const previousLocationIds = await managedLocations(tx, access.businessId, userId);
    await tx.delete(userLocations).where(and(eq(userLocations.businessId, access.businessId), eq(userLocations.userId, userId)));
    await tx.delete(membership).where(and(eq(membership.businessId, access.businessId), eq(membership.userId, userId)));
    const [account] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId));
    // Invitation addresses are stored lower-cased (`lib/admin/owner-invitations.ts`).
    if (account) {
      await tx.delete(ownerInvitation)
        .where(and(eq(ownerInvitation.businessId, access.businessId), eq(ownerInvitation.email, account.email.toLowerCase())));
    }
    await tx.delete(pushSubscription).where(and(eq(pushSubscription.businessId, access.businessId), eq(pushSubscription.userId, userId)));
    await recordChange(tx, {
      businessId: access.businessId, subject: { userId }, subjectUserId: userId, byUserId: access.userId,
      before: { role: holder.role, locationIds: previousLocationIds }, after: { role: null, locationIds: [] },
    });
    return { ok: true as const };
  });
}
