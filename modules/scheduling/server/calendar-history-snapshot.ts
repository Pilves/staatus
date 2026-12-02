import { sql } from 'drizzle-orm';
import type { Tx } from '../../../db/tx';
import { recordShiftChanges } from './shift-changes';

/** Lock the observed holder and any incoming person before schedule locks (ADR 0027). */
export async function lockHistoryPeople(tx: Tx, businessId: string, periodId: string, shiftId: string, incoming?: string) {
  const { rows } = await tx.execute(sql`select employee_id from scheduling.shift_assignment where business_id=${businessId} and shift_id=${shiftId}`);
  const holder = rows[0]?.employee_id == null ? null : String(rows[0].employee_id);
  const people = [...new Set([holder, incoming].filter((v): v is string => !!v))].sort();
  for (const id of people) await tx.execute(sql`select id from public.employee where business_id=${businessId} and id=${id} for update`);
  return holder;
}
/** A transaction-observed shift, including generator and reminder state. */
export type HistorySnapshot = {
  id: string;
  periodId: string;
  locationId: string;
  roleId: string;
  /** The shift across versions; undo puts a removed shift back with it. */
  lineageId: string;
  startsAt: string;
  endsAt: string;
  isManualOverride: boolean;
  /** Planned unpaid break (ADR 0059); undo puts it back with the times. */
  breakMinutes: number;
  /** Absent when there is none, so a step stored before notes existed still matches. */
  note?: string;
  employeeId: string | null;
  assignmentId: string | null;
  assignedAt: string | null;
  remindedAt: string | null;
  unfilled: { eligibility: number; availability: number; minor: number; dailyRest: number; weeklyRest: number; nightWork?: number; maxHours: number } | null;
};
export type HistoryStep = { before: HistorySnapshot | null; after: HistorySnapshot | null };
/** An explicit null is an absent row, distinct from a zero override. */
export type NeedStep = { periodId: string; locationId: string; date: string; roleId: string; startTime: string; endTime: string;
  before: number | null; after: number | null; baseline: string; overridesBefore: string; overridesAfter: string };

/** Call with the period locked; the snapshots must describe the actual write. */
export async function historySnapshots(tx: Tx, businessId: string, periodId: string): Promise<HistorySnapshot[]> {
  const { rows } = await tx.execute(sql`
    select s.id, s.period_id, s.location_id, s.role_id, s.lineage_id, s.is_manual_override, s.note, s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at,
      a.employee_id, a.id as assignment_id, to_char(a.assigned_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as assigned_at, to_char(a.reminded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as reminded_at,
      u.shift_id as unfilled_id, u.eligibility, u.availability, u.minor, u.daily_rest, u.weekly_rest, u.night_work, u.max_hours
    from scheduling.shift s
    left join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id
    left join scheduling.unfilled_shift u on u.shift_id=s.id and u.business_id=s.business_id
    where s.business_id=${businessId} and s.period_id=${periodId} order by s.id
  `);
  return rows.map(r => ({
    id: String(r.id), periodId: String(r.period_id), locationId: String(r.location_id), roleId: String(r.role_id), lineageId: String(r.lineage_id),
    startsAt: new Date(Number(r.starts_at) * 1000).toISOString(), endsAt: new Date(Number(r.ends_at) * 1000).toISOString(),
    isManualOverride: Boolean(r.is_manual_override), breakMinutes: Number(r.break_minutes), ...(r.note == null ? {} : { note: String(r.note) }), employeeId: r.employee_id == null ? null : String(r.employee_id),
    assignmentId: r.assignment_id == null ? null : String(r.assignment_id),
    assignedAt: r.assigned_at == null ? null : String(r.assigned_at),
    remindedAt: r.reminded_at == null ? null : String(r.reminded_at),
    unfilled: r.unfilled_id == null ? null : { eligibility: Number(r.eligibility), availability: Number(r.availability), minor: Number(r.minor), dailyRest: Number(r.daily_rest), weeklyRest: Number(r.weekly_rest), ...(Number(r.night_work) ? { nightWork: Number(r.night_work) } : {}), maxHours: Number(r.max_hours) },
  }));
}

export function historyChanges(before: HistorySnapshot[], after: HistorySnapshot[], ids?: ReadonlySet<string>): HistoryStep[] {
  const previous = new Map(before.map(item => [item.id, item]));
  const next = new Map(after.map(item => [item.id, item]));
  return [...new Set([...previous.keys(), ...next.keys()])].filter(id => !ids || ids.has(id)).sort().flatMap(id => {
    const old = previous.get(id) ?? null;
    const current = next.get(id) ?? null;
    return JSON.stringify(old) === JSON.stringify(current) ? [] : [{ before: old, after: current }];
  });
}

/**
 * Store the server-observed pair in the edit transaction; clients receive only its opaque authority.
 * The same pair is the shift's append-only change record, so every
 * draft write that keeps an undo step also says who changed the shift.
 */
export async function recordHistory(tx: Tx, businessId: string, userId: string, steps: HistoryStep[], restored = false, needs: NeedStep[] = []) {
  await recordShiftChanges(tx, businessId, userId, steps, restored);
  if (!steps.length && !needs.length) return { id: null, steps };
  const { rows } = await tx.execute(sql`insert into scheduling.calendar_history (business_id,user_id,steps,needs) values (${businessId},${userId},${JSON.stringify(steps)}::jsonb,${needs.length ? JSON.stringify(needs) : null}::jsonb) returning id`);
  return { id: String(rows[0].id), steps };
}

/** A draft should have no published delivery/request records; never cascade them in history. */
export async function historyHasDependents(tx: Tx, businessId: string, shiftId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`select exists(select 1 from scheduling.shift_swap_request where business_id=${businessId} and (shift_id=${shiftId} or target_shift_id=${shiftId})) or exists(select 1 from scheduling.calendar_sync where business_id=${businessId} and shift_id=${shiftId}) as present`);
  return rows[0].present === true;
}
