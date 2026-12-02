import { historyChanges, historySnapshots, historyHasDependents, lockHistoryPeople, recordHistory, type HistoryStep } from './calendar-history-snapshot';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { role, schedulePeriod, shift, shiftAssignment } from '../../../db/schema/index';
import { loadSnapshot } from './generator/load';
import { lockedReview } from './calendar-publication';
import { personName } from '../../../lib/people/person-name';
import { leftBy } from '../../../lib/people/left';
import type { Interval } from '../rules/interval';
import { brokenRuleIds, brokenRules, existingFor, type BrokenRule } from '../rules/precheck';
import { inLocationScope, ownsEmployee, readableEmployee, tenantStaffAccess, type TenantStaffAccess } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import { isOverlapViolation, type Tx } from '../../../db/tx';
import { fittingBreak, ruleBreak } from './shift-break';
import { recordShiftStates, shiftStates } from './shift-changes';

// Manual editing of a draft, the project documentation §3.1 step 3.

/**
 * A rule the edit breaks. The manager may break any of them, filling a gap the
 * generator could not fill (§3.1 step 3), but an assignment or a retime saves
 * one only once the caller has confirmed each rule by name (`acknowledge`).
 * The rule ids are `brokenRuleIds` in `rules/precheck.ts`.
 * They are close to the generator's `UnfilledReasons` keys but not the same
 * strings (`daily_rest` here, `dailyRest` there).
 */
export type DraftWarning = BrokenRule;

export type DraftShift = {
  id: string;
  periodId: string;
  locationId: string;
  roleId: string;
  /** ISO-8601 instants; the column is a `tstzrange`, half-open `[start, end)`. */
  startsAt: string;
  endsAt: string;
  isManualOverride: boolean;
  /** The planned unpaid break as saved: a retime drops one that no longer fits (ADR 0059). */
  breakMinutes: number;
  employeeId: string | null;
};

export type DraftEdit = { shift: DraftShift; warnings: DraftWarning[]; history?: { id: string | null; steps: HistoryStep[] } };

/**
 * - `period_not_draft` — the period is published, idle or generating. Editing a
 *   published schedule in place is forbidden (AGENTS.md); the owner creates a
 *   new version instead.
 * - `shift_overlap` — the employee already works an overlapping shift in this
 *   period. The one hard stop, held by `shift_assignment_no_overlap`.
 */
export type DraftError =
  | OwnerAccessError
  | 'changed'
  | 'invalid_request'
  | 'invalid_id'
  | 'period_not_draft'
  | 'unknown_role'
  | 'unknown_employee'
  | 'shift_overlap'
  | 'shift_already_filled'
  | 'candidate_unavailable'
  | 'shift_in_past';

const uuidValue = z.string().regex(uuidPattern);

// An instant without an offset is ambiguous, and a shift is an absolute range
// — so the offset is required rather than guessed from the server's zone.
const instantValue = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/)
  .transform((value) => new Date(value))
  .refine((value) => !Number.isNaN(value.getTime()));

// Zod runs an object's own checks even when a field failed to parse, so the
// two may not be dates here at all.
const ordered = ({ startsAt, endsAt }: { startsAt: unknown; endsAt: unknown }) =>
  startsAt instanceof Date && endsAt instanceof Date && endsAt > startsAt;
const times = { startsAt: instantValue, endsAt: instantValue };
const shiftInput = z.object({ roleId: uuidValue, ...times }).strict().refine(ordered);

/** The rules the manager confirmed breaking ("Assign anyway", "Retime anyway"). */
export const acknowledgeInput = z.array(z.enum(brokenRuleIds)).max(brokenRuleIds.length).optional();

const retimeInput = z.object({ ...times, acknowledge: acknowledgeInput }).strict().refine(ordered);
const assignInput = z.object({ employeeId: uuidValue, onlyIfOpen: z.boolean().optional(), acknowledge: acknowledgeInput }).strict();
// Plain text; an empty note clears it (`shift_note_ck` holds the same limit).
const noteInput = z.object({ note: z.string().trim().max(500) }).strict();

const shiftColumns = {
  id: shift.id,
  periodId: shift.periodId,
  locationId: shift.locationId,
  roleId: shift.roleId,
  isManualOverride: shift.isManualOverride,
  breakMinutes: shift.breakMinutes,
  // Selected as epochs for the same reason `generator/load.ts` does it: the
  // driver hands back Postgres' text form for a range's bounds, which is not a
  // format `new Date` is required to parse.
  startsAt: sql<string>`extract(epoch from lower(${shift.timeRange}))`,
  endsAt: sql<string>`extract(epoch from upper(${shift.timeRange}))`,
};

type ShiftRow = { [K in keyof typeof shiftColumns]: K extends 'isManualOverride' ? boolean : K extends 'breakMinutes' ? number : string };

const toDraftShift = (row: ShiftRow, employeeId: string | null): DraftShift => ({
  id: row.id,
  periodId: row.periodId,
  locationId: row.locationId,
  roleId: row.roleId,
  startsAt: new Date(Number(row.startsAt) * 1000).toISOString(),
  endsAt: new Date(Number(row.endsAt) * 1000).toISOString(),
  isManualOverride: row.isManualOverride,
  breakMinutes: row.breakMinutes,
  employeeId,
});

const toInterval = (row: ShiftRow): Interval => ({
  start: new Date(Number(row.startsAt) * 1000),
  end: new Date(Number(row.endsAt) * 1000),
  breakMinutes: row.breakMinutes,
});

/** Postgres range literal for the `tstzrange` column, half-open like the schema. */
const rangeLiteral = (start: Date, end: Date): string =>
  `[${start.toISOString()},${end.toISOString()})`;

/**
 * The period every edit below is scoped to. Only a draft is editable: a
 * published schedule is never modified in place (§3.1 step 2), and an idle or
 * generating period has no draft to edit. It is also the one place the four
 * edits check the caller's locations, so none of them can forget to.
 */
async function draftPeriod(
  tx: Tx,
  access: TenantStaffAccess,
  periodId: string,
): Promise<{ locationId: string } | { error: DraftError }> {
  const [period] = await tx
    .select({ locationId: schedulePeriod.locationId, status: schedulePeriod.status })
    .from(schedulePeriod)
    .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)))
    // Hold the status through the edit: publish and generation claim this row too.
    .for('update');
  if (!period) return { error: 'not_found' };
  if (!inLocationScope(access, period.locationId)) return { error: 'forbidden' };
  if (period.status !== 'draft') return { error: 'period_not_draft' };
  return { locationId: period.locationId };
}

/**
 * Flags the shift as a manual override — what every edit does (§3.1 step 3) —
 * and doubles as the existence check: no row back means this period has no
 * such shift.
 */
async function claimShift(
  tx: Tx,
  businessId: string,
  periodId: string,
  shiftId: string,
): Promise<ShiftRow | undefined> {
  const [row] = await tx
    .update(shift)
    .set({ isManualOverride: true })
    .where(
      and(eq(shift.id, shiftId), eq(shift.businessId, businessId), eq(shift.periodId, periodId)),
    )
    .returning(shiftColumns);
  return row;
}

/**
 * Drops the generator's unfilled record for a shift an edit has just filled.
 *
 * The generator derives "unfilled" from the missing assignment and keeps the
 * per-shift reason counters in `scheduling.unfilled_shift`; leaving that row behind makes
 * the review screen report a filled shift as unfilled.
 */
async function clearUnfilled(tx: Tx, businessId: string, shiftId: string): Promise<void> {
  await tx.execute(sql`
    delete from scheduling.unfilled_shift
    where shift_id = ${shiftId} and business_id = ${businessId}
  `);
}

/**
 * Every rule the assignment breaks, in the §3.4 filter order.
 *
 * Every rule is evaluated, unlike the generator, which stops at the first filter
 * that rejects a candidate: the generator is counting why a shift went unfilled,
 * while a manager overriding it needs the whole picture before deciding.
 *
 * The snapshot is the generator's own, so availability, approved leave, the
 * accounting window and the superseded-version chain are read exactly once and
 * exactly one way. Its `worked` set omits this draft's non-override
 * assignments — the generator replaces those — but an edit sits alongside them,
 * so they are read back here. The shift being edited is excluded from both:
 * a rule function takes the candidate separately from what already exists.
 */
async function warningsFor(
  tx: Tx,
  businessId: string,
  periodId: string,
  target: { shiftId: string; employeeId: string; locationId: string; roleId: string; interval: Interval },
): Promise<DraftWarning[]> {
  const snapshot = await loadSnapshot(tx, businessId, periodId);
  const person = snapshot.employees.find((e) => e.id === target.employeeId);
  if (!person) return [];

  const { rows } = await tx.execute(sql`
    select
      s.id as shift_id,
      s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at
    from scheduling.shift s
    join scheduling.shift_assignment a
      on a.shift_id = s.id and a.business_id = s.business_id
    where s.business_id = ${businessId}
      and s.period_id = ${periodId}
      and a.employee_id = ${target.employeeId}
      and s.id <> ${target.shiftId}
  `);
  const assigned = rows.map((row) => ({
    employeeId: target.employeeId,
    shiftId: String(row.shift_id),
    start: new Date(Number(row.starts_at) * 1000),
    end: new Date(Number(row.ends_at) * 1000),
    breakMinutes: Number(row.break_minutes),
  }));
  // The precheck's own rule list, so what the assign list says before the
  // write and what the write says after cannot drift apart.
  return brokenRules(
    person,
    target,
    existingFor(snapshot.worked, assigned, target.employeeId, target.shiftId),
    snapshot,
  );
}

/**
 * The one hard stop, checked before the rules: no acknowledgement can put a
 * person on two overlapping shifts of one period. Same test as
 * `shift_assignment_no_overlap`, which still guards a concurrent write.
 */
async function overlapsOwnShift(
  tx: Tx, businessId: string, periodId: string, employeeId: string, shiftId: string, interval: Interval,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from scheduling.shift_assignment
    where business_id = ${businessId} and period_id = ${periodId}
      and employee_id = ${employeeId} and shift_id <> ${shiftId}
      and time_range && ${rangeLiteral(interval.start, interval.end)}::tstzrange
    limit 1
  `);
  return rows.length > 0;
}

/** A rule the manager has not confirmed breaking refuses the write, naming every rule it breaks. */
const unacknowledged = (warnings: DraftWarning[], acknowledge: readonly DraftWarning[]) =>
  warnings.some((rule) => !acknowledge.includes(rule))
    ? { error: 'candidate_unavailable' as DraftError, warnings }
    : null;

/**
 * Adds a shift to a draft. The location is the period's — a period covers one
 * location — so a request body cannot point a shift at a different one.
 */

export async function createShift(
  request: OwnerRequest,
  periodId: string,
  input: unknown,
): Promise<DraftEdit | { error: DraftError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  const parsed = shiftInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { roleId, startsAt, endsAt } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const period = await draftPeriod(tx, access, periodId);
    if ('error' in period) return period;
    const before = await historySnapshots(tx, access.businessId, periodId);

    const [found] = await tx
      .select({ id: role.id })
      .from(role)
      .where(and(eq(role.id, roleId), eq(role.businessId, access.businessId)));
    if (!found) return { error: 'unknown_role' as DraftError };

    const [created] = await tx
      .insert(shift)
      .values({
        businessId: access.businessId,
        periodId,
        locationId: period.locationId,
        roleId,
        timeRange: rangeLiteral(startsAt, endsAt),
        // Every manual edit is an override, so the next run leaves it alone
        // (§3.1 step 3, §3.2 "Manual override flag").
        isManualOverride: true,
        breakMinutes: ruleBreak(access.businessId, sql`${rangeLiteral(startsAt, endsAt)}::tstzrange`),
      })
      .returning(shiftColumns);

    // A new shift has nobody on it yet, so no rule can be broken. Review shows
    // it as unfilled until someone is assigned.
    return { shift: toDraftShift(created, null), warnings: [], history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, periodId), new Set([created.id]))) };
  });
}

export async function removeShift(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  expectedOpen = false,
): Promise<{ ok: true; history?: { id: string | null; steps: HistoryStep[] } } | { error: DraftError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const expectedHolder = await lockHistoryPeople(tx, access.businessId, periodId, shiftId);
    const period = await draftPeriod(tx, access, periodId);
    if ('error' in period) return period;
    await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and period_id=${periodId} and id=${shiftId} for update`);
    const currentHolder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${shiftId}`);
    if ((currentHolder.rows[0]?.employee_id ?? null) !== expectedHolder || (expectedOpen && currentHolder.rows.length > 0)) return { error: 'changed' as const };
    const before = await historySnapshots(tx, access.businessId, periodId);
    if (await historyHasDependents(tx, access.businessId, shiftId)) return { error: 'changed' as const };

    const [deleted] = await tx
      .delete(shift)
      .where(
        and(
          eq(shift.id, shiftId),
          eq(shift.businessId, access.businessId),
          eq(shift.periodId, periodId),
        ),
      )
      .returning({ id: shift.id });
    return deleted ? { ok: true as const, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, periodId), new Set([shiftId]))) } : { error: 'not_found' as DraftError };
  });
}

/**
 * Moves a draft shift to new times, keeping its holder. The common "30 minutes
 * later" edit is one change for review and one notification, instead of an
 * unassign, a new position and an assignment.
 *
 * The holder is judged on the new interval as an assignment judges them,
 * before anything is written: an overlap with their other shift in this
 * period is refused outright, and any rule the move breaks is refused, naming
 * every rule, unless `acknowledge` lists each one ("Retime anyway").
 * The `shift_assignment_no_overlap` guard follows the range (the assignment
 * row's copy is kept by trigger), so a concurrent edit cannot slip past it.
 */
export async function retimeShift(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  input: unknown,
): Promise<DraftEdit | { error: DraftError; warnings?: DraftWarning[] }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const parsed = retimeInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { startsAt, endsAt, acknowledge = [] } = parsed.data;

  try {
    return await withTenantContext(access.businessId, async (tx) => {
      const expectedHolder = await lockHistoryPeople(tx, access.businessId, periodId, shiftId);
      const period = await draftPeriod(tx, access, periodId);
      if ('error' in period) return period;
      await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and period_id=${periodId} and id=${shiftId} for update`);
      const currentHolder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${shiftId}`);
      if ((currentHolder.rows[0]?.employee_id ?? null) !== expectedHolder) return { error: 'changed' as const };
    const before = await historySnapshots(tx, access.businessId, periodId);
      const moved = await movedWarnings(tx, access.businessId, periodId, shiftId, { start: startsAt, end: endsAt });
      if ('error' in moved) return moved;
      const refused = unacknowledged(moved.warnings, acknowledge);
      if (refused) return refused;

      const [updated] = await tx
        .update(shift)
        .set({
          timeRange: rangeLiteral(startsAt, endsAt), isManualOverride: true,
          // The break the rules above counted; the shift's row lock holds it since.
          breakMinutes: moved.breakMinutes,
        })
        .where(
          and(eq(shift.id, shiftId), eq(shift.businessId, access.businessId), eq(shift.periodId, periodId)),
        )
        .returning(shiftColumns);
      if (!updated) return { error: 'not_found' as DraftError };
      return { shift: toDraftShift(updated, moved.holder), warnings: moved.warnings, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, periodId), new Set([shiftId]))) };
    });
  } catch (error) {
    if (isOverlapViolation(error)) return { error: 'shift_overlap' };
    throw error;
  }
}

/**
 * What moving a draft shift would mean for its holder, read in the caller's
 * transaction: nobody to judge for an open shift, a refusal for an overlap
 * with their own shift in the period, otherwise every rule they would break.
 *
 * The holder's row is locked before the rules are read, as an assignment
 * locks its person (`ownsEmployee`), so a retime is ordered with an erasure
 * (ADR 0026, 0027) and with another write for the same person, and reads what
 * that write committed.
 * An erased holder is refused: moving their shift could put them on work that
 * has not started.
 *
 * `breakMinutes` is the planned break the move keeps (`fittingBreak`, ADR
 * 0059), which the rules count and the retime writes, so a break the new
 * times drop is not taken off the hours judged.
 */
async function movedWarnings(
  tx: Tx, businessId: string, periodId: string, shiftId: string, interval: Interval,
): Promise<{ holder: string | null; breakMinutes: number; warnings: DraftWarning[] } | { error: DraftError }> {
  const [current] = await tx.select({
    ...shiftColumns,
    keptBreak: fittingBreak(sql`break_minutes`, sql`${rangeLiteral(interval.start, interval.end)}::tstzrange`).mapWith(Number),
  }).from(shift).where(and(
    eq(shift.id, shiftId), eq(shift.periodId, periodId), eq(shift.businessId, businessId),
  ));
  if (!current) return { error: 'not_found' };
  const breakMinutes = current.keptBreak;
  const [holder] = await tx
    .select({ employeeId: shiftAssignment.employeeId })
    .from(shiftAssignment)
    .where(and(eq(shiftAssignment.shiftId, shiftId), eq(shiftAssignment.businessId, businessId)));
  if (!holder) return { holder: null, breakMinutes, warnings: [] };
  if (!await ownsEmployee(tx, businessId, holder.employeeId)) return { error: 'unknown_employee' };
  // Nor is a holder moved onto work from their left date that has not started
  // (ADR 0061); a correction to work already done stays theirs, as removal leaves it.
  if (interval.start > new Date() && await leftByStart(tx, businessId, holder.employeeId, interval.start)) return { error: 'unknown_employee' };
  if (await overlapsOwnShift(tx, businessId, periodId, holder.employeeId, shiftId, interval)) return { error: 'shift_overlap' };
  const warnings = await warningsFor(tx, businessId, periodId, {
    shiftId, employeeId: holder.employeeId, locationId: current.locationId, roleId: current.roleId,
    interval: { ...interval, breakMinutes },
  });
  return { holder: holder.employeeId, breakMinutes, warnings };
}

/**
 * Whether the person has left by `at` (ADR 0061). Read after their row is
 * locked, so it is the date a concurrent departure committed or waits to
 * write; nobody assigns them from then on, acknowledged or not.
 */
async function leftByStart(tx: Tx, businessId: string, employeeId: string, at: Date): Promise<boolean> {
  const { rows } = await tx.execute(sql`select 1 from public.employee e
    where e.id = ${employeeId} and e.business_id = ${businessId} and ${leftBy('e', sql`${at.toISOString()}::timestamptz`)}`);
  return rows.length > 0;
}

/**
 * The rules a retime would break for the holder, without writing it: what the
 * assistant names on its proposal card, so confirming acknowledges them.
 */
export async function previewRetime(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  input: unknown,
): Promise<{ warnings: DraftWarning[] } | { error: DraftError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const parsed = retimeInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const period = await draftPeriod(tx, access, periodId);
    if ('error' in period) return period;
    const moved = await movedWarnings(tx, access.businessId, periodId, shiftId, { start: parsed.data.startsAt, end: parsed.data.endsAt });
    return 'error' in moved ? moved : { warnings: moved.warnings };
  });
}

/**
 * Puts one employee on one shift, replacing whoever held it. Every caller is
 * held to the acknowledgement: a rule break the input's
 * `acknowledge` leaves out is refused, named, and nothing is written. An
 * overlap in the same period is refused outright, and the database's own
 * refusal still stops a concurrent edit.
 */
export async function assignShift(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  input: unknown,
): Promise<DraftEdit | { error: DraftError; warnings?: DraftWarning[] }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const parsed = assignInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { employeeId, onlyIfOpen, acknowledge } = parsed.data;

  try {
    return await withTenantContext(access.businessId, async (tx) => {
      const expectedHolder = await lockHistoryPeople(tx, access.businessId, periodId, shiftId, employeeId);
      const period = await draftPeriod(tx, access, periodId);
      if ('error' in period) return period;
      await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and period_id=${periodId} and id=${shiftId} for update`);
      const currentHolder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${shiftId}`);
      if ((currentHolder.rows[0]?.employee_id ?? null) !== expectedHolder) return { error: onlyIfOpen && currentHolder.rows[0] ? 'shift_already_filled' as const : 'changed' as const };
    const before = await historySnapshots(tx, access.businessId, periodId);
      const result = await assignInDraft(tx, access, periodId, shiftId, employeeId, onlyIfOpen ?? false, acknowledge ?? []);
      return 'error' in result ? result : { ...result, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, periodId), new Set([shiftId]))) };
    });
  } catch (error) {
    if (isOverlapViolation(error)) return { error: 'shift_overlap' };
    throw error;
  }
}

/**
 * `assignShift` inside a transaction that already holds the draft period's
 * lock, so a caller can create a position and fill it as one write (a
 * paste). An overlap still surfaces as the database's exception.
 *
 * `acknowledge` is required: an assignment breaking any rule not in
 * it is refused, naming every rule it breaks, and nothing is written. An empty
 * list is the quick fill's and a first attempt's; there is no way to write a
 * break without naming it.
 */
export async function assignInDraft(
  tx: Tx,
  access: TenantStaffAccess,
  periodId: string,
  shiftId: string,
  employeeId: string,
  onlyIfOpen: boolean,
  acknowledge: readonly DraftWarning[],
): Promise<DraftEdit | { error: DraftError; warnings?: DraftWarning[] }> {
  // The subject is scoped as well as the period: a manager must not write
  // an assignment naming an employee outside their locations (§3.6), nor
  // read the warnings that assignment would derive from that employee.
  const readable = await readableEmployee(tx, access, employeeId);
  if (readable !== 'ok') {
    return { error: (readable === 'not_found' ? 'unknown_employee' : readable) as DraftError };
  }

  const [current] = await tx.select(shiftColumns).from(shift).where(and(
    eq(shift.id, shiftId), eq(shift.periodId, periodId), eq(shift.businessId, access.businessId),
  ));
  if (!current) return { error: 'not_found' as DraftError };
  if (await leftByStart(tx, access.businessId, employeeId, toInterval(current).start)) {
    return { error: 'unknown_employee' as DraftError };
  }
  // Overview is a quick fill, never a silent replacement or rule override.
  // The period lock serializes this check with other edits and publishing.
  if (onlyIfOpen) {
    if (toInterval(current).start <= new Date()) return { error: 'shift_in_past' as DraftError };
    const [holder] = await tx.select({ id: shiftAssignment.id }).from(shiftAssignment).where(and(
      eq(shiftAssignment.shiftId, shiftId), eq(shiftAssignment.businessId, access.businessId),
    ));
    if (holder) return { error: 'shift_already_filled' as DraftError };
  }
  if (await overlapsOwnShift(tx, access.businessId, periodId, employeeId, shiftId, toInterval(current))) {
    return { error: 'shift_overlap' as DraftError };
  }
  // Read before the write: the shift itself is left out of what the person
  // already works, so the answer is the one the write would give after it.
  const warnings = await warningsFor(tx, access.businessId, periodId, {
    shiftId, employeeId, locationId: current.locationId, roleId: current.roleId, interval: toInterval(current),
  });
  // Named, so the confirmation (or a refused paste) can say which rule stopped it.
  const refused = unacknowledged(warnings, acknowledge);
  if (refused) return refused;
  const updated = await claimShift(tx, access.businessId, periodId, shiftId);
  if (!updated) return { error: 'not_found' as DraftError };

  // A swap is a reassignment (§3.2): the shift keeps its id, only the
  // assignment row changes.
  await tx
    .delete(shiftAssignment)
    .where(
      and(
        eq(shiftAssignment.shiftId, shiftId),
        eq(shiftAssignment.businessId, access.businessId),
      ),
    );
  await tx
    .insert(shiftAssignment)
    .values({ businessId: access.businessId, shiftId, employeeId });
  await clearUnfilled(tx, access.businessId, shiftId);
  return { shift: toDraftShift(updated, employeeId), warnings };
}

/** Leaves the shift open. Still an override — the next run must not refill it. */
export async function unassignShift(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
): Promise<DraftEdit | { error: DraftError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const expectedHolder = await lockHistoryPeople(tx, access.businessId, periodId, shiftId);
    const period = await draftPeriod(tx, access, periodId);
    if ('error' in period) return period;
    await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and period_id=${periodId} and id=${shiftId} for update`);
    const currentHolder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${shiftId}`);
    if ((currentHolder.rows[0]?.employee_id ?? null) !== expectedHolder) return { error: 'changed' as const };
    const before = await historySnapshots(tx, access.businessId, periodId);

    const updated = await claimShift(tx, access.businessId, periodId, shiftId);
    if (!updated) return { error: 'not_found' as DraftError };

    await tx
      .delete(shiftAssignment)
      .where(
        and(
          eq(shiftAssignment.shiftId, shiftId),
          eq(shiftAssignment.businessId, access.businessId),
        ),
      );

    // Nobody is on the shift, so no rule applies to it.
    return { shift: toDraftShift(updated, null), warnings: [], history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, periodId), new Set([shiftId]))) };
  });
}

/**
 * Sets the note a manager leaves on one draft shift for whoever works it,
 *or clears it. Only the note is written: not the override flag,
 * which keeps the generator off a shift's person and hours and which a note
 * says nothing about. A note is not a shift change (§3.1): it reaches the
 * holder when the draft is published, and nobody is notified of it. It is an
 * undo step like any edit, so the page's other steps still match the shift.
 */
export async function setShiftNote(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  input: unknown,
): Promise<{ note: string | null; history?: { id: string | null; steps: HistoryStep[] } } | { error: DraftError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const parsed = noteInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const expectedHolder = await lockHistoryPeople(tx, access.businessId, periodId, shiftId);
    const period = await draftPeriod(tx, access, periodId);
    if ('error' in period) return period;
    await tx.execute(sql`select id from scheduling.shift where business_id=${access.businessId} and period_id=${periodId} and id=${shiftId} for update`);
    const currentHolder = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${access.businessId} and shift_id=${shiftId}`);
    if ((currentHolder.rows[0]?.employee_id ?? null) !== expectedHolder) return { error: 'changed' as const };
    const before = await historySnapshots(tx, access.businessId, periodId);
    const [updated] = await tx
      .update(shift)
      .set({ note: parsed.data.note || null })
      .where(and(eq(shift.id, shiftId), eq(shift.businessId, access.businessId), eq(shift.periodId, periodId)))
      .returning({ note: shift.note });
    if (!updated) return { error: 'not_found' as DraftError };
    return { ...updated, history: await recordHistory(tx, access.businessId, access.userId, historyChanges(before, await historySnapshots(tx, access.businessId, periodId), new Set([shiftId]))) };
  });
}

/** What "Clear this draft" would remove, read under the same lock and token as the venue review (ADR 0042). */
export type ClearDraftPreview = {
  token: string;
  shifts: number;
  /** Shifts somebody is on; `people` names them, distinct, in shift order and by surname within one start. */
  assigned: number;
  people: string[];
};

const clearInput = z
  .object({
    venue: uuidValue,
    token: z.string().regex(/^[a-f0-9]{64}$/),
    periodId: uuidValue.optional(),
  })
  .strict();

/**
 * The drafts a clear touches: the ones the venue review lists (changed drafts
 * and first unpublished versions), exactly as publish and discard do. An
 * unchanged parallel copy is excluded there too, so a draft equal to its
 * published version has nothing to clear. `periodId` narrows the scope to one
 * of them for the period page.
 */
async function clearScope(
  tx: Tx,
  access: TenantStaffAccess,
  venue: string,
  periodId?: string,
): Promise<{ token: string; periodIds: string[] } | { error: DraftError | 'calendar_busy' }> {
  const read = await lockedReview(tx, access, venue);
  if (!('review' in read) || !read.review) return { error: read.error as DraftError | 'calendar_busy' };
  return {
    token: read.review.token,
    periodIds: read.review.periods.map((p) => p.periodId).filter((id) => !periodId || id === periodId),
  };
}

export async function previewClearDraft(
  request: OwnerRequest,
  venue: string,
  periodId?: string,
): Promise<ClearDraftPreview | { error: DraftError | 'calendar_busy' }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(venue) || (periodId !== undefined && !uuidPattern.test(periodId))) return { error: 'invalid_id' };
  if (!inLocationScope(access, venue)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    const scope = await clearScope(tx, access, venue, periodId);
    if ('error' in scope) return scope;
    if (!scope.periodIds.length) return { token: scope.token, shifts: 0, assigned: 0, people: [] };
    const { rows } = await tx.execute(sql`
      select s.id, e.first_name, e.last_name
      from scheduling.shift s
      left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e on e.id = a.employee_id and e.business_id = s.business_id
      where s.business_id = ${access.businessId} and s.period_id in ${scope.periodIds}
      order by lower(s.time_range), e.last_name, e.first_name, s.id
    `);
    const held = rows.filter((r) => r.first_name !== null);
    const people = [...new Set(held.map((r) => personName({ firstName: String(r.first_name), lastName: String(r.last_name) })))];
    return { token: scope.token, shifts: rows.length, assigned: held.length, people };
  });
}

/**
 * Empties the venue's current drafts: every shift (and, by cascade, its
 * assignment and unfilled record) goes; the draft rows stay, so the dates
 * remain planned and empty. The token must match a review of the same state,
 * as for publish and discard, so a draft that changed since is refused whole.
 * Discard changes remains the way back to the published version.
 */
export async function clearDraft(
  request: OwnerRequest,
  body: unknown,
): Promise<{ ok: true; shifts: number } | { error: DraftError | 'calendar_busy' | 'review_stale' }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = clearInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { venue, token, periodId } = parsed.data;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    const scope = await clearScope(tx, access, venue, periodId);
    if ('error' in scope) return scope;
    if (scope.token !== token || !scope.periodIds.length) return { error: 'review_stale' as const };
    // Each cleared shift records its removal; read before the delete takes it.
    await recordShiftStates(tx, access.businessId, access.userId, await shiftStates(tx, access.businessId, { periodIds: scope.periodIds }), 'remove');
    const deleted = await tx
      .delete(shift)
      .where(and(eq(shift.businessId, access.businessId), inArray(shift.periodId, scope.periodIds)))
      .returning({ id: shift.id });
    return { ok: true as const, shifts: deleted.length };
  });
}
