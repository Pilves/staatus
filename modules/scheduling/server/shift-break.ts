import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { uuidPattern } from '../../../lib/people/input';
import { inLocationScope, tenantStaffAccess, type OwnerAccessError, type OwnerRequest } from './access';
import { historyChanges, historySnapshots, lockHistoryPeople, recordHistory, type HistoryStep } from './calendar-history-snapshot';

/** The longest break a shift may plan; `shift_break_minutes_ck` holds the same. */
export const MAX_BREAK_MINUTES = 240;

/**
 * The break a new shift over `range` takes from its business's rule (* ADR 0059): `default_break_minutes` on a shift longer than
 * `break_after_minutes`, else none. Only a newly planned shift reads it; a
 * copy (next version, restore, undo) and a move (retime, paste) keep the
 * break the shift already has.
 */
export const ruleBreak = (businessId: string, range: SQL): SQL => sql`(
  select case when upper(${range}) - lower(${range}) > make_interval(mins => b.break_after_minutes)
    then b.default_break_minutes else 0 end
  from public.business b where b.id = ${businessId})`;

/**
 * A kept break while it still fits the shift's new `range` (ADR 0059): a move
 * or retime keeps the break, never the default. One as long as the shift or
 * longer, which the panel refuses too, is dropped to 0 (owner decision
 * 2026-10-28): a shift that short carries no break.
 */
export const fittingBreak = (breakMinutes: SQL | number, range: SQL): SQL =>
  sql`case when ${breakMinutes} < extract(epoch from upper(${range}) - lower(${range})) / 60 then ${breakMinutes} else 0 end`;

export type ShiftBreakError = OwnerAccessError | 'invalid_id' | 'invalid_request' | 'period_not_draft' | 'changed';

const input = z.object({ breakMinutes: z.number().int().min(0).max(MAX_BREAK_MINUTES) }).strict();

/**
 * Plans a draft shift's unpaid break. Like every manual edit it marks the shift
 * a manual override (§3.1 step 3), so a run leaves it alone, and it is one undo
 * step. A break as long as the shift is refused. A published shift is never
 * written: the panel prepares the next version first, as for a retime.
 *
 * It asks for no acknowledgement: a break moves nobody's working hours in time,
 * so no rest or availability rule changes. The hours cap a shorter break can
 * tip is named again in the review before publishing and in the compliance
 * report, which read the break.
 */
export async function setShiftBreak(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  body: unknown,
): Promise<{ breakMinutes: number; history: { id: string | null; steps: HistoryStep[] } } | { error: ShiftBreakError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { breakMinutes } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const expectedHolder = await lockHistoryPeople(tx, access.businessId, periodId, shiftId);
    // Held through the write, as every draft edit holds it: publish and generation claim this row too.
    const { rows: [period] } = await tx.execute(sql`
      select location_id, status from scheduling.schedule_period
      where business_id = ${access.businessId} and id = ${periodId} for update
    `);
    if (!period) return { error: 'not_found' as const };
    if (!inLocationScope(access, String(period.location_id))) return { error: 'forbidden' as const };
    if (period.status !== 'draft') return { error: 'period_not_draft' as const };
    const { rows: [current] } = await tx.execute(sql`
      select extract(epoch from upper(time_range) - lower(time_range)) / 60 as minutes
      from scheduling.shift
      where business_id = ${access.businessId} and period_id = ${periodId} and id = ${shiftId}
      for update
    `);
    if (!current) return { error: 'not_found' as const };
    const currentHolder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${shiftId}`);
    if ((currentHolder.rows[0]?.employee_id ?? null) !== expectedHolder) return { error: 'changed' as const };
    if (breakMinutes >= Number(current.minutes)) return { error: 'invalid_request' as const };
    const before = await historySnapshots(tx, access.businessId, periodId);
    await tx.execute(sql`
      update scheduling.shift set break_minutes = ${breakMinutes}, is_manual_override = true
      where business_id = ${access.businessId} and period_id = ${periodId} and id = ${shiftId}
    `);
    const after = await historySnapshots(tx, access.businessId, periodId);
    return { breakMinutes, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, after, new Set([shiftId]))) };
  });
}
