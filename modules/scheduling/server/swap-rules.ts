import { sql, type SQL } from 'drizzle-orm';
import { AccountingWindowTooShortError, loadSnapshot } from './generator/load';
import type { Snapshot } from './generator/types';
import type { DraftWarning } from './draft';
import type { SwapView } from './swaps';
import { leftBy } from '../../../lib/people/left';
import { isHardAvailable, saidAvailable } from '../rules/availability';
import { hasDailyRest } from '../rules/daily-rest';
import { isEligible } from '../rules/eligibility';
import { compareHoursToWish, fallbackTarget, hoursTarget } from '../rules/hours-wish';
import { hoursWithin, type Interval } from '../rules/interval';
import { UnknownJurisdictionError } from '../rules/jurisdiction';
import { withinHoursLimit } from '../rules/max-hours';
import { isMinorAt, minorRulesAllow } from '../rules/minor';
import { nightWorkCheck } from '../rules/night-work';
import { hasWeeklyRest, weeklyRestMinimum } from '../rules/weekly-rest';
import type { Tx } from '../../../db/tx';

// Who may take a shift: the rules a taker would break and the colleagues who can
// take an offer. Reads only; no lock, no write. Locking lives in `swaps.ts`.

/**
 * Every rule the taker would break, in the §3.4 filter order — the same
 * vocabulary `draft.ts` reports for a manual edit, because this is the same
 * decision: a person put on a shift outside the generator.
 *
 * Nothing here blocks. An approver is told, and decides; only an overlap is
 * refused, and that refusal belongs to the database.
 *
 * The snapshot of a *published* period already carries every assignment in the
 * accounting window, so only the shift being swapped is taken back out: the
 * taker does not yet work it, and the rules take the candidate separately from
 * what already exists.
 */
export function warningsFor(
  snapshot: Snapshot,
  employeeId: string,
  target: { shiftId: string; locationId: string; roleId: string; interval: Interval },
): DraftWarning[] {
  const person = snapshot.employees.find((e) => e.id === employeeId);
  if (!person) return [];
  const existing = snapshot.worked
    .filter((w) => w.employeeId === employeeId && w.shiftId !== target.shiftId)
    // The hours rules leave planned breaks out, as the generator's do (ADR 0059); rest reads start and end only.
    .map((w): Interval => ({ start: w.start, end: w.end, breakMinutes: w.breakMinutes }));

  const { rules, timeZone } = snapshot;
  const warnings: DraftWarning[] = [];
  if (!isEligible(person, target)) warnings.push('eligibility');
  if (!isHardAvailable(target.interval, person.templates, person.exceptions, timeZone)) {
    warnings.push('availability');
  }
  if (
    isMinorAt(person.isMinor, person.dateOfBirth, target.interval.start) &&
    !minorRulesAllow(target.interval, existing, person, rules, timeZone)
  ) {
    warnings.push('minor');
  }
  if (!hasDailyRest(target.interval, existing, rules.minDailyRestHours)) warnings.push('daily_rest');
  const minWeeklyRest = weeklyRestMinimum(
    rules,
    person,
    target.interval,
    existing,
    snapshot.accountingWindow,
    snapshot.accountingPeriodWeeks,
  );
  if (!hasWeeklyRest(target.interval, existing, minWeeklyRest)) {
    warnings.push('weekly_rest');
  }
  if (!nightWorkCheck(target.interval, existing, rules.nightWork, timeZone).ok) warnings.push('night_work');
  if (
    !withinHoursLimit(
      target.interval,
      existing,
      snapshot.accountingWindow,
      person.maxWeeklyHours,
      snapshot.accountingPeriodWeeks,
      person.hoursAllowances, timeZone,
    )
  ) {
    warnings.push('max_hours');
  }
  return warnings;
}

export type PoolMember = { id: string; firstName: string; lastName: string };

/**
 * Employee `e` is someone the offerer's shift could go to (ADR 0058): not
 * erased, with a login to be told through, at the shift's location in its role
 * and not left by its start (`eligibleForShift`). Only for a shift the offerer
 * holds: an id that is not theirs admits nobody.
 */
export const offerCandidate = (offererId: string, shiftId: SQL | string) => sql`
  e.erased_at is null
  and e.user_id is not null
  and exists (
    select 1 from public.membership m
    where m.business_id = e.business_id and m.user_id = e.user_id
  )
  and exists (
    select 1 from scheduling.shift s
    join scheduling.shift_assignment a
      on a.shift_id = s.id and a.business_id = s.business_id and a.employee_id = ${offererId}
    join public.employee_location el
      on el.location_id = s.location_id and el.business_id = s.business_id
    join public.employee_role er
      on er.role_id = s.role_id and er.business_id = s.business_id
      and er.employee_id = el.employee_id
    where s.id = ${shiftId} and s.business_id = e.business_id
      and el.employee_id = e.id
      -- Nobody is offered a shift from the day they leave (ADR 0061).
      and not ${leftBy('e', sql`lower(s.time_range)`)}
  )`;

export type OfferShift = { shiftId: string; periodId: string; locationId: string; roleId: string; interval: Interval };

/** The facts the rules read of each shift, in start order. */
export async function offerShifts(tx: Tx, businessId: string, shiftIds: string[]): Promise<OfferShift[]> {
  const { rows } = await tx.execute(sql`
    select id, period_id, location_id, role_id, break_minutes,
           extract(epoch from lower(time_range)) as starts_at,
           extract(epoch from upper(time_range)) as ends_at
    from scheduling.shift
    where id = any(${sql.param(shiftIds)}::uuid[]) and business_id = ${businessId}
    order by lower(time_range), id
  `);
  return rows.map((row) => ({
    shiftId: String(row.id),
    periodId: String(row.period_id),
    locationId: String(row.location_id),
    roleId: String(row.role_id),
    interval: { start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000), breakMinutes: Number(row.break_minutes) },
  }));
}

/** The period's rules, or null when they cannot be built: a check that was not made admits nobody. */
export async function snapshotOrNull(tx: Tx, businessId: string, periodId: string): Promise<Snapshot | null> {
  try {
    return await loadSnapshot(tx, businessId, periodId);
  } catch (error) {
    if (error instanceof AccountingWindowTooShortError || error instanceof UnknownJurisdictionError) return null;
    throw error;
  }
}

/**
 * The colleagues of `pool` who can take the shift: those the
 * approver would be shown no warning for (`approvalWarnings`): overlap, hard
 * availability, rest, night work, minors' rules and hours over the full
 * accounting period. Furthest below their hours wish first (§3.4 step 7,
 * ADR 0019), then by name and id, so the same facts always give the same
 * order. The offer form lists them; an open offer goes to the first of them
 * who also said they can work then (`availableTaker`).
 */
export function whoCanTake(snapshot: Snapshot, shift: OfferShift, pool: PoolMember[]): PoolMember[] {
  const fallback = fallbackTarget(snapshot.employees);
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const candidates = pool.flatMap((member) => {
    const person = snapshot.employees.find((e) => e.id === member.id);
    if (!person || approvalWarnings(snapshot, member.id, shift).length > 0) return [];
    const hours = snapshot.worked
      .filter((w) => w.employeeId === member.id && w.shiftId !== shift.shiftId)
      .reduce((sum, w) => sum + hoursWithin(w, snapshot.accountingWindow), 0);
    return [{ ...member, hours, target: hoursTarget(person, fallback) }];
  });
  candidates.sort((a, b) =>
    compareHoursToWish(a, b) || cmp(a.firstName, b.firstName) || cmp(a.lastName, b.lastName) || cmp(a.id, b.id));
  return candidates.map(({ id, firstName, lastName }) => ({ id, firstName, lastName }));
}

/**
 * Who an open offer goes to at once (ADR 0058), or null: the first colleague
 * `whoCanTake` ranks of those who said they can work then (`saidAvailable`).
 */
export function availableTaker(snapshot: Snapshot, shift: OfferShift, pool: PoolMember[]): string | null {
  const said = pool.filter((member) => {
    const person = snapshot.employees.find((e) => e.id === member.id);
    return person !== undefined && saidAvailable(shift.interval, person.templates, person.exceptions, snapshot.timeZone);
  });
  return whoCanTake(snapshot, shift, said)[0]?.id ?? null;
}

/**
 * `overlap` is swap-only: a draft edit cannot create one (the grid refuses it
 * outright), but here the taker's other shift is known before Approve and the
 * database would refuse the reassignment anyway (`shift_overlap`).
 */
export type SwapApproval = SwapView & { warnings: (DraftWarning | 'overlap')[]; canDecide: boolean };

/**
 * What the approver is shown for this taker on this shift: every rule they
 * would break, and an overlap with a shift they already work. The manager's
 * queue and an automatic claim's own check (ADR 0055) read the same list.
 */
export function approvalWarnings(
  snapshot: Snapshot,
  takerId: string,
  target: { shiftId: string; locationId: string; roleId: string; interval: Interval },
): SwapApproval['warnings'] {
  const warnings: SwapApproval['warnings'] = warningsFor(snapshot, takerId, target);
  // Half-open, like the `tstzrange` the overlap constraint compares.
  const overlaps = snapshot.worked.some(
    (w) =>
      w.employeeId === takerId && w.shiftId !== target.shiftId &&
      w.start < target.interval.end && target.interval.start < w.end,
  );
  if (overlaps) warnings.push('overlap');
  return warnings;
}
