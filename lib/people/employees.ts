import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ageAt } from './age';
import { withTenantContext } from '../../db/client';
import { business, employee, employeeInvitation, employeeLocation, employeeRole, location, membership, role, user } from '../../db/schema/index';
import { hoursBasisOf, maxHours } from './hours-basis';
import { invitationState, type EmployeeInvitationState } from './employee-invitations';
import { employeeInput, isoDateValue, uuidPattern, type EmployeeInput } from './input';
import { leftAt, leftBy } from './left';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../auth/owner-access';
import { employeeScope, inLocationScope, readableEmployee, readableRetainedEmployee, tenantStaffAccess, type TenantStaffAccess } from '../auth/tenant-access';
import { enqueueCalendarAccess } from '../jobs/calendar-access';
import { removeFromFutureDrafts } from '../gdpr/requests';
import type { Tx } from '../../db/tx';

export type EmployeeSummary = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  gcalEmail: string | null;
  isMinor: boolean;
  compulsoryEducation: boolean;
  dateOfBirth: string | null;
  minWeeklyHours: number | null;
  maxWeeklyHours: number | null;
  /** The employee's own wish (§3.8), read-only here. */
  desiredWeeklyHours: number | null;
  /** Summed working time agreed in this person's contract (§3.3, TLS §52(2)). */
  summedWorkingTime: boolean;
  /** When GDPR erasure was fulfilled (§2.5); the record is then read-only. */
  erasedAt: string | null;
  /** The first local day they no longer work here (ADR 0061); null while they do. */
  leftOn: string | null;
};
export type EmployeeDetail = EmployeeSummary & { locationIds: string[]; roleIds: string[]; mainRoleId?: string | null };
/**
 * The list carries each employee's sign-in state so the row can offer the
 * invitation (§3.6), and their links so the shift panel can tell who is
 * eligible (§3.4 step 1).
 */
export type EmployeeListItem = EmployeeDetail & {
  invitation: EmployeeInvitationState;
  /** The linked account's membership role; null for a person with no login. */
  access: typeof membership.$inferSelect.role | null;
  /** `leftOn` has arrived in the business's time zone: People lists them under Left only. */
  hasLeft: boolean;
};
type EmployeeError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'unknown_location' | 'unknown_role' | 'erased' | 'already_linked';

const columns = {
  id: employee.id, firstName: employee.firstName, lastName: employee.lastName, email: employee.email,
  phone: employee.phone, gcalEmail: employee.gcalEmail, isMinor: employee.isMinor,
  compulsoryEducation: employee.compulsoryEducation, dateOfBirth: employee.dateOfBirth,
  minWeeklyHours: employee.minWeeklyHours, maxWeeklyHours: employee.maxWeeklyHours,
  desiredWeeklyHours: employee.desiredWeeklyHours,
  summedWorkingTime: employee.summedWorkingTime,
  erasedAt: employee.erasedAt,
  leftOn: employee.leftOn,
};

const summary = <T extends { erasedAt: Date | null }>(row: T) => ({ ...row, erasedAt: row.erasedAt?.toISOString() ?? null });

/**
 * A location manager manages the people at the locations they run (* amending ADR 0014): they see only those locations on a person, and a
 * person they add or edit must stay at one of them. Other locations are the
 * owner's to change, so an edit keeps them as they were.
 */
const visibleLocations = (access: TenantStaffAccess, ids: string[]) => ids.filter((id) => inLocationScope(access, id));
const managerLocationsValid = (access: TenantStaffAccess, ids: string[]) =>
  access.locationIds === 'all' || (ids.length > 0 && ids.every((id) => inLocationScope(access, id)));

function fields(data: EmployeeInput) {
  const age = ageAt(data.dateOfBirth, new Date());
  const minor = age === null ? data.isMinor : age < 18;
  return {
    firstName: data.firstName, lastName: data.lastName, email: data.email, phone: data.phone,
    // The date of birth wins over the checkbox once it is known; the flag
    // only decides for people whose date is not recorded (rules/minor.ts).
    isMinor: minor, compulsoryEducation: minor && data.compulsoryEducation,
    dateOfBirth: data.dateOfBirth,
    minWeeklyHours: data.minWeeklyHours, maxWeeklyHours: data.maxWeeklyHours,
    summedWorkingTime: data.summedWorkingTime,
  };
}

// Referenced locations and roles must belong to this tenant. The foreign keys
// keep the links pointing at rows that exist; this check is what keeps another
// tenant's ids out, and it runs in the write transaction so it cannot be
// answered against a business the write does not belong to. The hours limits
// are held to the business's basis (ADR 0045); the share lock keeps a basis
// switch, which rewrites every limit, from landing between check and write.
async function assertReferences(tx: Tx, businessId: string, data: EmployeeInput): Promise<EmployeeError | null> {
  if (data.mainRoleId && !data.roleIds.includes(data.mainRoleId)) return 'unknown_role';
  // `business` is the tenant root (no RLS); the id is the caller's own.
  const [tenant] = await tx.select({ hoursBasis: business.hoursBasis }).from(business)
    .where(eq(business.id, businessId)).for('share');
  const ceiling = maxHours(hoursBasisOf(tenant?.hoursBasis));
  if ([data.minWeeklyHours, data.maxWeeklyHours].some((hours) => hours !== null && hours > ceiling)) return 'invalid_request';
  if (data.locationIds.length) {
    const found = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.businessId, businessId), inArray(location.id, data.locationIds)));
    if (found.length !== data.locationIds.length) return 'unknown_location';
  }
  if (data.roleIds.length) {
    const found = await tx.select({ id: role.id }).from(role)
      .where(and(eq(role.businessId, businessId), inArray(role.id, data.roleIds)));
    if (found.length !== data.roleIds.length) return 'unknown_role';
  }
  return null;
}

async function writeLinks(tx: Tx, businessId: string, employeeId: string, data: EmployeeInput) {
  if (data.locationIds.length) {
    await tx.insert(employeeLocation).values(data.locationIds.map((locationId) => ({ businessId, employeeId, locationId })));
  }
  if (data.roleIds.length) {
    await tx.insert(employeeRole).values(data.roleIds.map((roleId) => ({ businessId, employeeId, roleId, isMain: roleId === data.mainRoleId })));
  }
}

export async function listEmployees(request: OwnerRequest): Promise<{ employees: EmployeeListItem[] } | { error: EmployeeError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  // At most one live invitation per employee (partial unique index), so the
  // join cannot multiply rows; a spent one is history and does not join.
  const { rows, locations, roles } = await withTenantContext(access.businessId, async (tx) => ({
    rows: await tx
    .select({
      ...columns, userId: employee.userId, invitedUntil: employeeInvitation.expiresAt, access: membership.role,
      hasLeft: sql<boolean>`${leftBy('employee', sql`now()`)}`,
    })
    .from(employee)
    .leftJoin(employeeInvitation, and(
      eq(employeeInvitation.employeeId, employee.id),
      eq(employeeInvitation.businessId, employee.businessId),
      isNull(employeeInvitation.acceptedAt),
      isNull(employeeInvitation.revokedAt),
    ))
    // One membership per account and business (its primary key), so this join
    // cannot multiply rows either.
    .leftJoin(membership, and(eq(membership.userId, employee.userId), eq(membership.businessId, employee.businessId)))
    .where(and(eq(employee.businessId, access.businessId), employeeScope(access, employee.id)))
    .orderBy(asc(employee.lastName), asc(employee.firstName), asc(employee.id)),
    locations: await tx.select({ employeeId: employeeLocation.employeeId, id: employeeLocation.locationId })
      .from(employeeLocation).where(eq(employeeLocation.businessId, access.businessId)),
    roles: await tx.select({ employeeId: employeeRole.employeeId, id: employeeRole.roleId, isMain: employeeRole.isMain })
      .from(employeeRole).where(eq(employeeRole.businessId, access.businessId)),
  }));
  const idsOf = (links: { employeeId: string; id: string }[], employeeId: string) =>
    links.filter((link) => link.employeeId === employeeId).map((link) => link.id);
  const employees = rows.map(({ userId, invitedUntil, access: level, ...record }) => ({
    ...summary(record),
    locationIds: visibleLocations(access, idsOf(locations, record.id)),
    roleIds: idsOf(roles, record.id),
    ...(roles.find(link => link.employeeId === record.id && link.isMain)?.id && { mainRoleId: roles.find(link => link.employeeId === record.id && link.isMain)!.id }),
    invitation: invitationState(userId, invitedUntil),
    access: userId ? level : null,
  }));
  return { employees };
}

export async function getEmployee(request: OwnerRequest, employeeId: string): Promise<{ employee: EmployeeDetail } | { error: EmployeeError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    // Retained, because §2.5 keeps the person page reachable read-only after
    // erasure; a manager has no link to an erased person and is refused.
    const readable = await readableRetainedEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const [record] = await tx.select(columns).from(employee)
      .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)));
    if (!record) return { error: 'not_found' as const };
    const locations = await tx.select({ id: employeeLocation.locationId }).from(employeeLocation)
      .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, access.businessId)));
    const roles = await tx.select({ id: employeeRole.roleId, isMain: employeeRole.isMain }).from(employeeRole)
      .where(and(eq(employeeRole.employeeId, employeeId), eq(employeeRole.businessId, access.businessId)));
    const mainRoleId = roles.find(row => row.isMain)?.id;
    return { employee: { ...summary(record), locationIds: visibleLocations(access, locations.map((row) => row.id)), roleIds: roles.map((row) => row.id), ...(mainRoleId && { mainRoleId }) } };
  });
}

/**
 * `self: true` is Add person's "This is me": the new record is linked to the
 * caller's own account at once, with that account's email and no invitation.
 * The caller can only ever link themself (the id comes from the session), and
 * only once per business. Their membership is not touched, so an owner stays
 * an owner and simply gains an employee record (§3.6).
 */
export async function createEmployee(request: OwnerRequest, input: unknown): Promise<{ employee: EmployeeDetail } | { error: EmployeeError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const { self, ...rest } = typeof input === 'object' && input !== null ? input as Record<string, unknown> : { self: undefined };
  if (self !== undefined && self !== true) return { error: 'invalid_request' };
  // "This is me" links the caller's own account; it stays an owner's step.
  if (self && access.role !== 'owner') return { error: 'forbidden' };
  const parsed = employeeInput.safeParse(self ? rest : input);
  if (!parsed.success) return { error: 'invalid_request' };
  if (!managerLocationsValid(access, parsed.data.locationIds)) return { error: 'forbidden' };
  if (!self) return withTenantContext(access.businessId, (tx) => insertEmployee(tx, access.businessId, parsed.data));

  return withTenantContext(access.businessId, async (tx) => {
    // Serialises two "This is me" saves for the same business; without it both
    // could pass the check below. `no key update` leaves ordinary employee
    // inserts (which key-share the row) unblocked. `business` is the tenant
    // root (no RLS) and the id is the caller's own.
    await tx.execute(sql`select id from public.business where id = ${access.businessId} for no key update`);
    const [linked] = await tx.select({ id: employee.id }).from(employee)
      .where(and(eq(employee.businessId, access.businessId), eq(employee.userId, access.userId))).limit(1);
    if (linked) return { error: 'already_linked' as const };
    // `user` is the global identity (no RLS); this reads only the caller's row.
    const [account] = await tx.select({ email: user.email }).from(user).where(eq(user.id, access.userId));
    if (!account) return { error: 'unauthorized' as const };
    const result = await insertEmployee(tx, access.businessId, { ...parsed.data, email: account.email });
    if ('error' in result) return result;
    await tx.update(employee).set({ userId: access.userId })
      .where(and(eq(employee.id, result.employee.id), eq(employee.businessId, access.businessId)));
    return { employee: { ...result.employee, email: account.email } };
  });
}

/** The write behind `createEmployee`, for a caller already inside the tenant transaction (the team import). */
export async function insertEmployee(tx: Tx, businessId: string, data: EmployeeInput): Promise<{ employee: EmployeeDetail } | { error: EmployeeError }> {
  const referenceError = await assertReferences(tx, businessId, data);
  if (referenceError) return { error: referenceError };
  const [created] = await tx.insert(employee).values({ businessId, ...fields(data) }).returning(columns);
  await writeLinks(tx, businessId, created.id, data);
  return { employee: { ...summary(created), locationIds: data.locationIds, roleIds: data.roleIds, ...(data.mainRoleId && { mainRoleId: data.mainRoleId }) } };
}

export async function updateEmployee(request: OwnerRequest, employeeId: string, input: unknown): Promise<{ employee: EmployeeDetail } | { error: EmployeeError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = employeeInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  if (!managerLocationsValid(access, parsed.data.locationIds)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    // Retained, so an owner still reaches an erased record and
    // `writeEmployeeUpdate` can answer `erased` rather than `not_found`.
    const readable = await readableRetainedEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    if (access.locationIds === 'all') return writeEmployeeUpdate(tx, access.businessId, employeeId, parsed.data);
    const kept = (await tx.select({ id: employeeLocation.locationId }).from(employeeLocation)
      .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, access.businessId))))
      .map((row) => row.id).filter((id) => !inLocationScope(access, id));
    const result = await writeEmployeeUpdate(tx, access.businessId, employeeId, { ...parsed.data, locationIds: [...kept, ...parsed.data.locationIds] });
    return 'error' in result ? result : { employee: { ...result.employee, locationIds: visibleLocations(access, result.employee.locationIds) } };
  });
}

/** The write behind `updateEmployee`, for a caller already inside the tenant transaction (the team import). */
export async function writeEmployeeUpdate(tx: Tx, businessId: string, employeeId: string, data: EmployeeInput): Promise<{ employee: EmployeeDetail } | { error: EmployeeError }> {
  const referenceError = await assertReferences(tx, businessId, data);
  if (referenceError) return { error: referenceError };
  // Erasure closed the record (§2.5): writing a name back would undo it.
  const [current] = await tx.select({ erasedAt: employee.erasedAt, email: employee.email }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId))).for('update');
  if (!current) return { error: 'not_found' };
  if (current.erasedAt) return { error: 'erased' };
  // Correcting a mailbox also withdraws any access offered to the old one.
  if (current.email?.trim().toLowerCase() !== data.email?.trim().toLowerCase()) {
    await tx.update(employeeInvitation).set({ revokedAt: new Date(), tokenHash: null })
      .where(and(eq(employeeInvitation.businessId, businessId),
        eq(employeeInvitation.employeeId, employeeId), isNull(employeeInvitation.acceptedAt),
        isNull(employeeInvitation.revokedAt)));
  }
  const [updated] = await tx.update(employee).set(fields(data))
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)))
    .returning(columns);
  if (!updated) return { error: 'not_found' };
  // Team-calendar readers follow the locations (§3.5); an edit that leaves
  // them alone sends Google nothing.
  const before = await tx.select({ id: employeeLocation.locationId }).from(employeeLocation)
    .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, businessId)));
  if (before.length !== data.locationIds.length || before.some((row) => !data.locationIds.includes(row.id))) {
    await enqueueCalendarAccess(tx, businessId, employeeId);
  }
  await tx.delete(employeeLocation)
    .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, businessId)));
  const [oldMain] = data.mainRoleId === undefined ? await tx.select({ id: employeeRole.roleId }).from(employeeRole)
    .where(and(eq(employeeRole.employeeId, employeeId), eq(employeeRole.businessId, businessId), eq(employeeRole.isMain, true))) : [];
  const mainRoleId = data.mainRoleId === undefined ? (oldMain && data.roleIds.includes(oldMain.id) ? oldMain.id : null) : data.mainRoleId;
  await tx.delete(employeeRole)
    .where(and(eq(employeeRole.employeeId, employeeId), eq(employeeRole.businessId, businessId)));
  await writeLinks(tx, businessId, employeeId, { ...data, mainRoleId });
  return { employee: { ...summary(updated), locationIds: data.locationIds, roleIds: data.roleIds, ...(mainRoleId && { mainRoleId }) } };
}

export type LeftError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'owner_access';

const leftInput = z.object({ leftOn: isoDateValue.nullable() }).strict();

/**
 * Marks a person as left from a date, or brings them back with `leftOn: null`
 * (G2, ADR 0061). From that local day they have no access to this business,
 * are in no candidate pool and hear nothing from it; the date may be past,
 * today or still to come, and needs no job, because every reader compares it
 * with now. Their history, payroll and exports keep the name.
 *
 * An owner, or a location manager for the people at their locations. Leaving
 * ends a login's access here, and a business keeps an owner, so an owner's
 * level is changed first; access levels are the owner's, so a
 * manager marks only people who sign in as employees, never themselves.
 * Bringing someone back restores their access, not the shifts they lost.
 */
export async function setEmployeeLeft(
  request: OwnerRequest, employeeId: string, input: unknown,
): Promise<{ employee: { id: string; leftOn: string | null } } | { error: LeftError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = leftInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { leftOn } = parsed.data;
  const { businessId } = access;
  const person = and(eq(employee.id, employeeId), eq(employee.businessId, businessId));

  return withTenantContext(businessId, async (tx) => {
    // Locks the row first, as erasure does: a generation run share-locks its
    // pool and an assignment locks its person (ADR 0026, 0027), so each is
    // ordered before this or reads the date it writes.
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const [login] = await tx.select({ role: membership.role }).from(employee)
      .innerJoin(membership, and(eq(membership.userId, employee.userId), eq(membership.businessId, employee.businessId)))
      .where(person);
    if (login?.role === 'owner') return { error: 'owner_access' as const };
    if (access.locationIds !== 'all' && login && login.role !== 'employee') return { error: 'forbidden' as const };

    if (leftOn === null) {
      await tx.update(employee).set({ leftOn: null }).where(person);
      // After the write: the team calendars they read before are granted again (§3.5).
      await enqueueCalendarAccess(tx, businessId, employeeId);
      return { employee: { id: employeeId, leftOn: null } };
    }
    // Reconcile at the start of the local departure day without retaining an address in the delayed job.
    const delay = await tx.execute<{ seconds: number }>(sql`select greatest(0, ceil(extract(epoch from
      (${leftOn}::date::timestamp at time zone b.time_zone) - now()))) as seconds
      from public.business b where b.id=${businessId}`);
    await tx.update(employee).set({ leftOn }).where(person);
    if (Number(delay.rows[0].seconds) > 0) await enqueueCalendarAccess(tx, businessId, employeeId, true, Number(delay.rows[0].seconds), false);
    // Rescheduling a past departure into the future restores sharing immediately.
    await enqueueCalendarAccess(tx, businessId, employeeId, true);

    // Their work from that day leaves every draft by erasure's own removal, in
    // its lock order (ADR 0027): after this row's update, before the drafts.
    // The published version changes at the next publish (§3.1).
    await removeFromFutureDrafts(tx, businessId, employeeId, sql`(select ${leftAt('e')} from public.employee e
      where e.id = ${employeeId} and e.business_id = ${businessId})`);
    return { employee: { id: employeeId, leftOn } };
  });
}

/**
 * What Add person's "This is me" needs: the caller's own email, or null when
 * the option does not apply (not an owner here, or already linked to a person).
 */
export async function readSelfOption(request: OwnerRequest): Promise<{ email: string } | null> {
  const access = await ownerAccess(request);
  if ('error' in access) return null;
  return withTenantContext(access.businessId, async (tx) => {
    const [linked] = await tx.select({ id: employee.id }).from(employee)
      .where(and(eq(employee.businessId, access.businessId), eq(employee.userId, access.userId))).limit(1);
    if (linked) return null;
    const [account] = await tx.select({ email: user.email }).from(user).where(eq(user.id, access.userId));
    return account ? { email: account.email } : null;
  });
}
