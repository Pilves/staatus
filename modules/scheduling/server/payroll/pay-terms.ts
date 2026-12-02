import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../../db/client';
import { business, employee, employeeRole, role } from '../../../../db/schema';
import { hoursBasisOf, maxContractHours, type HoursBasis } from '../../../../lib/people/hours-basis';
import { uuidPattern } from '../../../../lib/people/input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../access';
import { entryInForce, loadRates, rateInForce, tenantToday, upcoming, writeRate, type RateEntry, type RatePer } from './rates';

// The payroll terms of a person (payroll.md §3c.2): the agreed weekly hours on
// the employee record, and their dated hourly rates (ADR 0044), an override of
// the role rates for every role or for one role, or a monthly salary for every
// role (ADR 0046). Owner-only by `ownerAccess`;
// no manager or employee read selects any of it. Gated on scheduling (ADR 0028).

export type PayTerms = {
  employeeId: string;
  name: string;
  /** The person's own rate for every role in force today; null leaves every shift at its role's rate. */
  rate: string | null;
  /** Whether `rate` is euros an hour or a monthly salary. */
  per: RatePer;
  contractWeeklyHours: string | null;
  /** The roles the person holds: the role's rate today and the person's override for that one role, when set. */
  roles: { roleId: string; role: string; roleRate: string | null; ownRate: string | null }[];
  /** The person's rate changes dated after today; `roleId` null is the override for every role, null `rate` ends it. */
  upcoming: { roleId: string | null; from: string; rate: string | null; per: RatePer }[];
};
type PayTermsError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'not_found' | 'erased';
export type PayRateError = PayTermsError | 'unknown_role' | 'period_closed';

/** Euros with at most two decimals; a comma is accepted because an Estonian keyboard types one. */
export const rate = z.string().trim().regex(/^\d{1,6}([.,]\d{1,2})?$/).transform((value) => value.replace(',', '.'));
/** A calendar day, `2026-11-01`, that exists. */
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value);
});
const termsInput = z.object({
  // A week's or a month's by the business's basis (ADR 0045), held to that basis's ceiling in the write.
  contractWeeklyHours: z.number().multipleOf(0.5).gt(0).lte(maxContractHours('month')).nullable(),
}).strict();
const rateInput = z.object({
  employeeId: z.string().regex(uuidPattern).optional(),
  roleId: z.string().regex(uuidPattern).optional(),
  rate: rate.nullable(),
  /** `month` is a monthly salary, for a person's every role only (ADR 0046); absent is `hour`. */
  per: z.enum(['hour', 'month']).optional(),
  /** The day the rate applies from; today on the tenant's calendar when absent. */
  from: day.optional(),
}).strict().refine((value) => value.employeeId !== undefined || value.roleId !== undefined)
  .refine((value) => value.per !== 'month' || (value.employeeId !== undefined && value.roleId === undefined));

export async function listPayTerms(request: OwnerRequest): Promise<{ employees: PayTerms[]; today: string; hoursBasis: HoursBasis } | { error: PayTermsError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const rows = await tx.select({
      employeeId: employee.id, firstName: employee.firstName, lastName: employee.lastName, contractWeeklyHours: employee.contractWeeklyHours,
    }).from(employee)
      .where(and(eq(employee.businessId, access.businessId), isNull(employee.erasedAt)))
      .orderBy(asc(employee.firstName), asc(employee.lastName), asc(employee.id));
    const held = await tx.select({ employeeId: employeeRole.employeeId, roleId: role.id, role: role.name })
      .from(employeeRole).innerJoin(role, and(eq(role.id, employeeRole.roleId), eq(role.businessId, employeeRole.businessId)))
      .where(eq(employeeRole.businessId, access.businessId))
      .orderBy(asc(role.name), asc(role.id));
    const rates = await loadRates(tx, access.businessId);
    const today = await tenantToday(tx, access.businessId);
    // `business` is the tenant root (no RLS); the id is the caller's own.
    const [tenant] = await tx.select({ hoursBasis: business.hoursBasis }).from(business).where(eq(business.id, access.businessId));
    return {
      today,
      hoursBasis: hoursBasisOf(tenant?.hoursBasis),
      employees: rows.map(({ firstName, lastName, ...row }) => {
        const mine = held.filter((h) => h.employeeId === row.employeeId);
        const own = entryInForce(rates, { employeeId: row.employeeId, roleId: null }, today);
        return {
          ...row, name: `${firstName} ${lastName}`,
          rate: own?.rate ?? null, per: own?.per ?? 'hour',
          roles: mine.map((h) => ({
            roleId: h.roleId, role: h.role,
            roleRate: rateInForce(rates, { employeeId: null, roleId: h.roleId }, today),
            ownRate: rateInForce(rates, { employeeId: row.employeeId, roleId: h.roleId }, today),
          })),
          upcoming: [null, ...mine.map((h) => h.roleId)].flatMap((roleId) =>
            upcoming(rates, { employeeId: row.employeeId, roleId }, today).map((change) => ({ roleId, ...change })))
            .sort((a, b) => a.from.localeCompare(b.from)),
        };
      }),
    };
  });
}

/** A role's rate as the owner's role form shows it: in force today, and the changes dated after today. */
export type RoleRate = { rate: string | null; upcoming: { from: string; rate: string | null }[] };

/**
 * Owner only, unlike `listRoles`: a role's rate is pay data a manager does not
 * see, so it is not a column of the shared list.
 */
export async function listRoleRates(request: OwnerRequest): Promise<{ rates: Record<string, RoleRate>; today: string } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const rows = await tx.select({ id: role.id }).from(role).where(eq(role.businessId, access.businessId));
    const rates = await loadRates(tx, access.businessId);
    const today = await tenantToday(tx, access.businessId);
    return {
      today,
      rates: Object.fromEntries(rows.map((row) => {
        const key = { employeeId: null, roleId: row.id };
        return [row.id, { rate: rateInForce(rates, key, today), upcoming: upcoming(rates, key, today) }];
      })),
    };
  });
}

export async function setPayTerms(
  request: OwnerRequest,
  employeeId: string,
  body: unknown,
): Promise<{ employeeId: string; contractWeeklyHours: string | null } | { error: PayTermsError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = termsInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const [person] = await tx.select({ erasedAt: employee.erasedAt }).from(employee)
      .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)));
    if (!person) return { error: 'not_found' as const };
    if (person.erasedAt) return { error: 'erased' as const };
    // Share-locked so a basis switch, which rewrites every figure, cannot land between check and write.
    const [tenant] = await tx.select({ hoursBasis: business.hoursBasis }).from(business)
      .where(eq(business.id, access.businessId)).for('share');
    const hours = parsed.data.contractWeeklyHours;
    if (hours !== null && hours > maxContractHours(hoursBasisOf(tenant?.hoursBasis))) return { error: 'invalid_request' as const };
    const [saved] = await tx.update(employee).set({
      contractWeeklyHours: parsed.data.contractWeeklyHours === null ? null : String(parsed.data.contractWeeklyHours),
    }).where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)))
      .returning({ employeeId: employee.id, contractWeeklyHours: employee.contractWeeklyHours });
    return saved;
  });
}

/**
 * Dates one rate (ADR 0044): a role's (`roleId`), a person's for every role
 * (`employeeId`) or a person's for one role (both). `rate` null ends the rate
 * at that level from `from`. `per: 'month'` makes a person's rate for every
 * role a monthly salary (ADR 0046). The same level and day again replaces the figure;
 * a day inside a closed payroll period is refused with `period_closed`.
 */
export async function setPayRate(request: OwnerRequest, body: unknown): Promise<{ entry: RateEntry } | { error: PayRateError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = rateInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { employeeId = null, roleId = null } = parsed.data;
  return withTenantContext(access.businessId, async (tx) => {
    if (employeeId !== null) {
      const [person] = await tx.select({ erasedAt: employee.erasedAt }).from(employee)
        .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)));
      if (!person) return { error: 'not_found' as const };
      if (person.erasedAt) return { error: 'erased' as const };
    }
    if (roleId !== null) {
      const [found] = await tx.select({ id: role.id }).from(role).where(and(eq(role.id, roleId), eq(role.businessId, access.businessId)));
      if (!found) return { error: 'unknown_role' as const };
    }
    const from = parsed.data.from ?? await tenantToday(tx, access.businessId);
    const { rate: figure, per = 'hour' } = parsed.data;
    return writeRate(tx, access.businessId, { employeeId, roleId, rate: figure, per: figure === null ? 'hour' : per, from });
  });
}
