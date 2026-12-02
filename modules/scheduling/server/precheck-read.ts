import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { inLocationScope, tenantStaffAccess, type TenantStaffAccess } from '../../../lib/auth/tenant-access';
import type { WorkedInterval } from './generator/types';
import { loadSnapshot, type TenantTx } from './generator/load';
import { uuidPattern } from '../../../lib/people/input';
import type { OwnerAccessError, OwnerRequest } from '../../../lib/auth/owner-access';
import { hasLeftBy, isEligible } from '../rules/eligibility';
import { hoursWithin } from '../rules/interval';
import { brokenRules, existingFor, firstBroken, type BrokenRule, type PrecheckResult, type PrecheckTarget } from '../rules/precheck';

export type FillingCandidate = {
  id: string;
  name: string;
  reason: PrecheckResult | null;
  hoursAfter: number;
};

export type ShiftPrecheck = {
  /** Scoped names for the Overview filling leaf; same rules as the schedule panel. */
  candidates?: FillingCandidate[];
  window?: { start: string; end: string; timeZone: string };
  /**
   * The first rule each eligible person would break on this shift, null when
   * none. Only people who hold the shift's location and role are named: they
   * sit at a location the caller manages, so a manager learns nothing about
   * anybody outside it.
   */
  results: Record<string, PrecheckResult | null>;
  /** Everyone the tenant has, counted by that first reason — "Why unfilled", as it stands now. */
  reasons: Partial<Record<PrecheckResult, number>>;
  /**
   * Every rule each person the caller may assign would break, in the §3.4
   * order, so one confirmation can name them all before anything is written.
   *Unlike `results` it covers people without the role or the
   * location too, eligibility then first; nobody outside the caller's
   * locations is listed, as `readableEmployee` would refuse their write.
   */
  rules: Record<string, BrokenRule[]>;
};

type PrecheckError = OwnerAccessError | 'invalid_id' | 'period_not_draft';

/**
 * Every assignment in the draft, the edited shift's own included; the caller
 * leaves that one out per person. The snapshot's worked set carries only this
 * draft's overrides, but a manual edit sits beside the generator's picks too,
 * which is why `draft.ts` reads them back as well.
 */
async function draftAssignments(tx: TenantTx, businessId: string, periodId: string): Promise<WorkedInterval[]> {
  const { rows } = await tx.execute(sql`
    select
      a.employee_id,
      s.id as shift_id,
      s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at
    from scheduling.shift s
    join scheduling.shift_assignment a
      on a.shift_id = s.id and a.business_id = s.business_id
    where s.business_id = ${businessId} and s.period_id = ${periodId}
  `);
  return rows.map((r) => ({
    employeeId: String(r.employee_id),
    shiftId: String(r.shift_id),
    start: new Date(Number(r.starts_at) * 1000),
    end: new Date(Number(r.ends_at) * 1000),
    breakMinutes: Number(r.break_minutes),
  }));
}

/**
 * The rules check the assign write runs, run read-only for everybody at once,
 * so the shift panel can name the broken rule beside each
 * person before the manager picks one. Advisory: the write stays the source of
 * truth and still answers with its own list.
 */
export async function precheckShift(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
): Promise<{ precheck: ShiftPrecheck } | { error: PrecheckError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const { businessId } = access;

  return withTenantContext(businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select
        p.location_id,
        p.status,
        s.role_id,
        s.break_minutes,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at
      from scheduling.schedule_period p
      join scheduling.shift s on s.period_id = p.id and s.business_id = p.business_id
      where p.id = ${periodId} and p.business_id = ${businessId} and s.id = ${shiftId}
    `);
    const row = rows[0];
    if (!row) return { error: 'not_found' as PrecheckError };
    if (!inLocationScope(access, String(row.location_id))) return { error: 'forbidden' as PrecheckError };
    if (row.status !== 'draft') return { error: 'period_not_draft' as PrecheckError };

    const target = {
      locationId: String(row.location_id),
      roleId: String(row.role_id),
      interval: { start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000), breakMinutes: Number(row.break_minutes) },
    };
    return { precheck: await precheckTarget(tx, access, periodId, target, shiftId) };
  });
}

/**
 * The precheck of one target in a period: an existing shift, whose holder is
 * no candidate and whose own assignment is left out of everybody's work, or,
 * without `shiftId`, a shift that would be added to it.
 */
export async function precheckTarget(
  tx: TenantTx,
  access: TenantStaffAccess,
  periodId: string,
  target: PrecheckTarget,
  shiftId = '',
): Promise<ShiftPrecheck> {
  const { businessId, locationIds } = access;
  const snapshot = await loadSnapshot(tx, businessId, periodId);
  const assigned = await draftAssignments(tx, businessId, periodId);
  const holder = assigned.find((a) => a.shiftId === shiftId)?.employeeId;

  const names = await tx.execute(sql`
    select id, first_name || ' ' || last_name as name
    from public.employee where business_id = ${businessId}
      and id = any(${sql.param(snapshot.employees.filter((person) => isEligible(person, target)).map((person) => person.id))}::uuid[])
  `);
  const nameById = new Map(names.rows.map((r) => [String(r.id), String(r.name)]));
  const precheck: ShiftPrecheck = {
    results: {}, reasons: {}, candidates: [], rules: {},
    window: { start: snapshot.accountingWindow.start.toISOString(), end: snapshot.accountingWindow.end.toISOString(), timeZone: snapshot.timeZone },
  };
  for (const person of snapshot.employees) {
    // Whoever holds the shift is not a candidate for it, nor is anyone gone by then (ADR 0061).
    if (person.id === holder || hasLeftBy(person, target.interval.start)) continue;
    const existing = existingFor(snapshot.worked, assigned, person.id, shiftId);
    const result = firstBroken(person, target, existing, snapshot);
    // Eligibility is checked independently: an overlap can be the first
    // broken rule even for a person who does not hold this venue/role.
    const name = nameById.get(person.id);
    if (name !== undefined) precheck.candidates!.push({
      id: person.id, name, reason: result,
      hoursAfter: Math.round((existing.reduce((sum, interval) => sum + hoursWithin(interval, snapshot.accountingWindow), 0)
        + hoursWithin(target.interval, snapshot.accountingWindow)) * 10) / 10,
    });
    if (name !== undefined) precheck.results[person.id] = result;
    if (locationIds === 'all' || person.locationIds.some((id) => locationIds.includes(id))) {
      precheck.rules[person.id] = brokenRules(person, target, existing, snapshot);
    }
    if (result) precheck.reasons[result] = (precheck.reasons[result] ?? 0) + 1;
  }
  precheck.candidates!.sort((a, b) => Number(a.reason !== null) - Number(b.reason !== null) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return precheck;
}
