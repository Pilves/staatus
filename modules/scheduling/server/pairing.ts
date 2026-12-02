import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { employee, employeePairRule } from '@/db/schema';
import { uuidPattern } from '@/lib/people/input';
import type { Tx } from '@/db/tx';
import { employeeScope, readableEmployee, readableRetainedEmployee, tenantStaffAccess, type OwnerRequest, type TenantStaffAccess } from './access';

const ids = z.array(z.string().regex(uuidPattern)).max(500).refine((v) => new Set(v).size === v.length);
const inputSchema = z.object({ avoid: ids, mentors: ids, prefersSupport: z.boolean() }).strict()
  .refine((v) => v.prefersSupport ? v.mentors.length > 0 : v.mentors.length === 0);

/**
 * The people a location manager sees: those at a location they hold
 * (ADR 0049). Null for an owner, who sees everyone. A rule between someone
 * and a person outside this set is the owner's, kept and never shown.
 */
async function visiblePeople(tx: Tx, access: TenantStaffAccess) {
  if (access.locationIds === 'all') return null;
  const rows = await tx.select({ id: employee.id }).from(employee)
    .where(and(eq(employee.businessId, access.businessId), employeeScope(access, employee.id)));
  return new Set(rows.map((row) => row.id));
}

export async function getEmployeePairing(request: OwnerRequest, employeeId: string) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' as const };
  return withTenantContext(access.businessId, async (tx) => {
    const [person] = await tx.select({ id: employee.id }).from(employee).where(and(eq(employee.businessId, access.businessId), eq(employee.id, employeeId), isNull(employee.erasedAt)));
    if (!person) return { error: 'not_found' as const };
    const readable = await readableRetainedEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const visible = await visiblePeople(tx, access);
    const seen = (id: string) => !visible || visible.has(id);
    const rules = await tx.select().from(employeePairRule).where(eq(employeePairRule.businessId, access.businessId));
    const avoid = rules.filter((r) => r.kind === 'avoid' && (r.employeeId === employeeId || r.otherEmployeeId === employeeId))
      .map((r) => r.employeeId === employeeId ? r.otherEmployeeId : r.employeeId).filter(seen);
    const mentors = rules.filter((r) => r.kind === 'mentor' && r.employeeId === employeeId).map((r) => r.otherEmployeeId).filter(seen);
    return { pairing: { avoid, mentors, prefersSupport: mentors.length > 0 } };
  });
}

/**
 * Saves one person's working relationships. An owner's save replaces every
 * rule of theirs. A location manager's replaces only the rules
 * between this person and people the manager sees, and keeps the others as
 * the owner set them: a colleague outside their scope is `unknown_employee`
 * in the body, as an id that does not exist is. The checks below still run
 * over the whole set, so a kept rule can refuse a manager's change.
 */
export async function saveEmployeePairing(request: OwnerRequest, employeeId: string, input: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' as const };
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' as const };
  const { avoid, mentors } = parsed.data;
  if ([...avoid, ...mentors].includes(employeeId) || avoid.some((id) => mentors.includes(id))) return { error: 'invalid_request' as const };
  return withTenantContext(access.businessId, async (tx) => {
    // Serialize pair changes so two owners cannot concurrently create a mentor cycle.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${access.businessId}, 26))`);
    const people = await tx.select({ id: employee.id }).from(employee).where(and(eq(employee.businessId, access.businessId), isNull(employee.erasedAt)));
    const active = new Set(people.map((p) => p.id));
    if (!active.has(employeeId)) return { error: 'not_found' as const };
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const visible = await visiblePeople(tx, access);
    if ([...avoid, ...mentors].some((id) => !active.has(id) || (visible && !visible.has(id)))) return { error: 'unknown_employee' as const };
    const rules = await tx.select().from(employeePairRule).where(eq(employeePairRule.businessId, access.businessId));
    const replaced = (r: typeof rules[number]) => (r.employeeId === employeeId || (r.kind === 'avoid' && r.otherEmployeeId === employeeId))
      && (!visible || visible.has(r.employeeId === employeeId ? r.otherEmployeeId : r.employeeId));
    const remaining = rules.filter((r) => !replaced(r));
    const proposed = [
      ...remaining,
      ...avoid.map((id) => ({ employeeId: employeeId < id ? employeeId : id, otherEmployeeId: employeeId < id ? id : employeeId, kind: 'avoid' as const })),
      ...mentors.map((id) => ({ employeeId, otherEmployeeId: id, kind: 'mentor' as const })),
    ];
    const activeRules = proposed.filter((r) => active.has(r.employeeId) && active.has(r.otherEmployeeId));
    const learners = new Set(activeRules.filter((r) => r.kind === 'mentor').map((r) => r.employeeId));
    // An employee needing training cannot supervise someone else. Also reject
    // a soft avoidance rule that contradicts a training preference.
    if (activeRules.some((r) => r.kind === 'mentor' && (learners.has(r.otherEmployeeId) || activeRules.some((a) => a.kind === 'avoid' &&
      ((a.employeeId === r.employeeId && a.otherEmployeeId === r.otherEmployeeId) || (a.employeeId === r.otherEmployeeId && a.otherEmployeeId === r.employeeId)))))) {
      return { error: 'invalid_request' as const };
    }
    // Exactly the rules read above as replaced: the advisory lock keeps any
    // other save of this business out until this one commits.
    const gone = rules.filter(replaced);
    if (gone.length) {
      await tx.delete(employeePairRule).where(and(eq(employeePairRule.businessId, access.businessId), or(...gone.map((r) => and(
        eq(employeePairRule.employeeId, r.employeeId), eq(employeePairRule.otherEmployeeId, r.otherEmployeeId), eq(employeePairRule.kind, r.kind))))));
    }
    const added = proposed.slice(remaining.length);
    if (added.length) await tx.insert(employeePairRule).values(added.map((r) => ({ ...r, businessId: access.businessId })));
    return { ok: true as const };
  });
}
