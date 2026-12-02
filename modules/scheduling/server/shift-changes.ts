import { sql, type SQL } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import type { ShiftChangeKind } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import type { TenantTx } from './generator/load';
import { uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import { inLocationScope, tenantStaffAccess, type OwnerAccessError, type OwnerRequest } from './access';

/**
 * Who changed a shift, and when. Every draft write records the pair
 * of states it observed, the same pair the undo stack keeps
 * (`recordHistory`), and publish, discard and clear record the shifts they
 * took; this turns either into append-only `scheduling.shift_change` rows. A
 * swap or claim decision and a generator run record theirs here too. The app
 * role may only insert and read them, so nothing here updates a row.
 */

/** What a change row needs of a shift; a `HistorySnapshot` is one. */
export type ShiftState = {
  id: string;
  locationId: string;
  lineageId: string;
  /** ISO instants of the half-open range. */
  startsAt: string;
  endsAt: string;
  /** The planned unpaid break in minutes (ADR 0059). */
  breakMinutes: number;
  employeeId: string | null;
};
export type ShiftChangeStep = { before: ShiftState | null; after: ShiftState | null };

type Row = {
  kind: ShiftChangeKind; shift: ShiftState; previousEmployeeId?: string | null; previous?: ShiftState; previousBreakMinutes?: number;
};

/**
 * The changes one observed step made: an added or removed shift is one row; a
 * shift on both sides gives a row for new times, one for a new planned break
 * and one for a new holder, and none for what the record does not
 * show (override flag, reminder, reasons).
 */
function rowsOf({ before, after }: ShiftChangeStep, restored: boolean): Row[] {
  if (!before) return after ? [{ kind: restored ? 'restore' : 'create', shift: after }] : [];
  if (!after) return [{ kind: 'remove', shift: before }];
  const rows: Row[] = [];
  if (before.startsAt !== after.startsAt || before.endsAt !== after.endsAt) rows.push({ kind: 'retime', shift: after, previous: before });
  if (before.breakMinutes !== after.breakMinutes) rows.push({ kind: 'break', shift: after, previousBreakMinutes: before.breakMinutes });
  if (before.employeeId !== after.employeeId) {
    rows.push({
      kind: !before.employeeId ? 'assign' : !after.employeeId ? 'unassign' : 'reassign',
      shift: after,
      previousEmployeeId: before.employeeId,
    });
  }
  return rows;
}

/**
 * The author is stored as their person record here when they have one, so
 * erasure leaves them anonymised in the record; anyone else (an owner with no
 * person record) as their login. No login is no author: an automatic approval.
 */
const actor = (businessId: string, userId: string | null) => sql`
  actor as (
    select (select e.id from public.employee e
      where e.business_id = ${businessId} and e.user_id = ${userId} and e.erased_at is null
      order by e.id limit 1) as employee_id
  )`;

async function insertRows(tx: Tx, businessId: string, userId: string | null, rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const records = rows.map(({ kind, shift, previousEmployeeId = null, previous, previousBreakMinutes }) => ({
    location_id: shift.locationId, lineage_id: shift.lineageId, shift_id: shift.id, kind,
    employee_id: shift.employeeId, previous_employee_id: previousEmployeeId,
    starts_at: shift.startsAt, ends_at: shift.endsAt,
    previous_starts_at: previous?.startsAt ?? null, previous_ends_at: previous?.endsAt ?? null,
    break_minutes: previousBreakMinutes === undefined ? null : shift.breakMinutes,
    previous_break_minutes: previousBreakMinutes ?? null,
  }));
  await tx.execute(sql`
    with ${actor(businessId, userId)}
    insert into scheduling.shift_change
      (business_id, location_id, lineage_id, shift_id, kind, actor_user_id, actor_employee_id,
       employee_id, previous_employee_id, time_range, previous_time_range, break_minutes, previous_break_minutes)
    select ${businessId}, r.location_id, r.lineage_id, r.shift_id, r.kind,
      case when actor.employee_id is null then ${userId}::uuid end, actor.employee_id,
      r.employee_id, r.previous_employee_id,
      tstzrange(r.starts_at, r.ends_at, '[)'),
      case when r.previous_starts_at is not null then tstzrange(r.previous_starts_at, r.previous_ends_at, '[)') end,
      r.break_minutes, r.previous_break_minutes
    from jsonb_array_elements(${JSON.stringify(records)}::jsonb) with ordinality as e(value, n)
    cross join lateral jsonb_to_record(e.value) as r(
      location_id uuid, lineage_id uuid, shift_id uuid, kind text, employee_id uuid, previous_employee_id uuid,
      starts_at timestamptz, ends_at timestamptz, previous_starts_at timestamptz, previous_ends_at timestamptz,
      break_minutes smallint, previous_break_minutes smallint)
    cross join actor
    -- The identity id then follows the order the write observed.
    order by e.n
  `);
}

/** Records what each observed step changed; `restored` names an added shift a restore. */
export async function recordShiftChanges(
  tx: Tx, businessId: string, userId: string, steps: readonly ShiftChangeStep[], restored = false,
): Promise<void> {
  await insertRows(tx, businessId, userId, steps.flatMap((step) => rowsOf(step, restored)));
}

/**
 * The holder a swap or claim decision put on a shift and on its next draft's
 * copy (§3.8). A manager's or owner's decision is theirs, as an assignment is;
 * an automatic approval (ADR 0055, 0058) is nobody's, so it is stored with no
 * author as `auto_assign`.
 */
export async function recordDecision(
  tx: Tx, businessId: string, decider: string | 'automatic', steps: readonly ShiftChangeStep[],
): Promise<void> {
  const rows = steps.flatMap((step) => rowsOf(step, false));
  if (decider !== 'automatic') return insertRows(tx, businessId, decider, rows);
  await insertRows(tx, businessId, null, rows.map((row) => ({ ...row, kind: 'auto_assign' as const })));
}

/**
 * One row of `kind` for each shift `where` selects (alias `s`), with the holder
 * it has now: a generator run's record in one statement however many shifts it
 * wrote, so a large run stays as fast as before.
 */
export async function recordShiftsWhere(
  tx: TenantTx, businessId: string, userId: string | null, kind: 'create' | 'assign' | 'remove', where: SQL,
): Promise<void> {
  await tx.execute(sql`
    with ${actor(businessId, userId)}
    insert into scheduling.shift_change
      (business_id, location_id, lineage_id, shift_id, kind, actor_user_id, actor_employee_id, employee_id, time_range)
    select s.business_id, s.location_id, s.lineage_id, s.id, ${kind},
      case when actor.employee_id is null then ${userId}::uuid end, actor.employee_id, a.employee_id, s.time_range
    from scheduling.shift s
    left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
    cross join actor
    where s.business_id = ${businessId} and ${where}
    order by lower(s.time_range), s.id
  `);
}

/** One row of `kind` per shift, as it stood: a publish, a discarded draft or a cleared one. */
export async function recordShiftStates(
  tx: Tx, businessId: string, userId: string, states: readonly ShiftState[], kind: 'publish' | 'discard' | 'remove',
): Promise<void> {
  await insertRows(tx, businessId, userId, states.map((shift) => ({ kind, shift })));
}

/** The current state of the shifts with these ids, or of every shift in these periods. */
export async function shiftStates(
  tx: Tx, businessId: string, where: { shiftIds: readonly string[] } | { periodIds: readonly string[] },
): Promise<ShiftState[]> {
  const ids = 'shiftIds' in where ? where.shiftIds : where.periodIds;
  if (!ids.length) return [];
  const { rows } = await tx.execute(sql`
    select s.id, s.location_id, s.lineage_id, a.employee_id, s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at
    from scheduling.shift s
    left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
    where s.business_id = ${businessId}
      and ${'shiftIds' in where ? sql`s.id` : sql`s.period_id`} = any(${sql.param([...ids])}::uuid[])
    order by lower(s.time_range), s.id
  `);
  return rows.map((row) => ({
    id: String(row.id),
    locationId: String(row.location_id),
    lineageId: String(row.lineage_id),
    startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
    endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
    breakMinutes: Number(row.break_minutes),
    employeeId: row.employee_id == null ? null : String(row.employee_id),
  }));
}

export type ShiftHistoryEntry = {
  id: number;
  kind: ShiftChangeKind;
  changedAt: string;
  /** Null when the author's login no longer exists. */
  changedBy: string | null;
  person: string | null;
  previousPerson: string | null;
  startsAt: string;
  endsAt: string;
  previousStartsAt: string | null;
  previousEndsAt: string | null;
  /** A `break` row's planned break after and before the change; null on any other. */
  breakMinutes: number | null;
  previousBreakMinutes: number | null;
};

const name = (first: unknown, last: unknown) =>
  first == null ? null : personName({ firstName: String(first), lastName: String(last) });
const instant = (epoch: unknown) => (epoch == null ? null : new Date(Number(epoch) * 1000).toISOString());
const marksVersion = (kind: ShiftChangeKind) => kind === 'publish' || kind === 'discard';

/**
 * A shift's history across versions, newest first, for an owner or a manager
 * of its location. A publish or discard that follows another with no change
 * between them said nothing about this shift (the version moved on for
 * others), so only the first of such a run is listed; the rows all stay.
 * So is one change written twice in one transaction, as a swap decision writes
 * it to the published shift and to its next draft's copy.
 */
export async function readShiftHistory(
  request: OwnerRequest, shiftId: string,
): Promise<{ timeZone: string; entries: ShiftHistoryEntry[] } | { error: OwnerAccessError | 'invalid_id' }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(shiftId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const { rows: [shift] } = await tx.execute(sql`
      select s.lineage_id, s.location_id, b.time_zone
      from scheduling.shift s join public.business b on b.id = s.business_id
      where s.id = ${shiftId} and s.business_id = ${access.businessId}
    `);
    if (!shift) return { error: 'not_found' as const };
    if (!inLocationScope(access, String(shift.location_id))) return { error: 'forbidden' as const };
    const { rows } = await tx.execute(sql`
      select c.id, c.kind, c.changed_at,
        ae.first_name as actor_first, ae.last_name as actor_last, u.email as actor_email,
        e.first_name, e.last_name, pe.first_name as previous_first, pe.last_name as previous_last,
        extract(epoch from c.changed_at) as changed_epoch,
        extract(epoch from lower(c.time_range)) as starts_at, extract(epoch from upper(c.time_range)) as ends_at,
        extract(epoch from lower(c.previous_time_range)) as previous_starts_at,
        extract(epoch from upper(c.previous_time_range)) as previous_ends_at,
        c.break_minutes, c.previous_break_minutes
      from scheduling.shift_change c
      left join public.employee ae on ae.id = c.actor_employee_id and ae.business_id = c.business_id
      left join public."user" u on u.id = c.actor_user_id
      left join public.employee e on e.id = c.employee_id and e.business_id = c.business_id
      left join public.employee pe on pe.id = c.previous_employee_id and pe.business_id = c.business_id
      where c.business_id = ${access.businessId} and c.lineage_id = ${shift.lineage_id}
        and c.location_id = ${shift.location_id}
      order by c.changed_at, c.id
    `);
    const entries: ShiftHistoryEntry[] = [];
    for (const row of rows) {
      const kind = row.kind as ShiftChangeKind;
      const entry: ShiftHistoryEntry = {
        id: Number(row.id),
        kind,
        changedAt: instant(row.changed_epoch)!,
        changedBy: name(row.actor_first, row.actor_last) ?? (row.actor_email == null ? null : String(row.actor_email)),
        person: name(row.first_name, row.last_name),
        previousPerson: name(row.previous_first, row.previous_last),
        startsAt: instant(row.starts_at)!,
        endsAt: instant(row.ends_at)!,
        previousStartsAt: instant(row.previous_starts_at),
        previousEndsAt: instant(row.previous_ends_at),
        breakMinutes: row.break_minutes == null ? null : Number(row.break_minutes),
        previousBreakMinutes: row.previous_break_minutes == null ? null : Number(row.previous_break_minutes),
      };
      const last = entries[entries.length - 1];
      if (last && marksVersion(kind) && marksVersion(last.kind)) continue;
      if (last && (['kind', 'changedAt', 'changedBy', 'person', 'previousPerson', 'startsAt', 'endsAt', 'breakMinutes', 'previousBreakMinutes'] as const)
        .every((key) => entry[key] === last[key])) continue;
      entries.push(entry);
    }
    return { timeZone: String(shift.time_zone), entries: entries.reverse() };
  });
}
