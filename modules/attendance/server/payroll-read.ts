import { sql } from 'drizzle-orm';
import type { Tx } from '../../../db/tx';

// The only door scheduling's payroll (ADR 0028) and the employee's own month
// report (`employee-month.ts`) have into attendance data, published by
// attendance the way `scheduling/server/attendance-read.ts` is published by
// scheduling. Neither queries `attendance.*` itself (AGENTS.md "Module
// isolation").

/** `shiftId` is the scheduled shift the entry was clocked against, null for unscheduled work. */
export type WorkedInterval = { employeeId: string; shiftId: string | null; start: Date; end: Date };

/**
 * Closed entries at `locationId`, or at every location when it is absent
 * (a salary is split by work everywhere, ADR 0046), only `employeeId`'s when
 * it is given, overlapping `[from, to)`, unclipped: the caller decides how to
 * count the part outside. Voided entries are not work, and an open entry has
 * no end yet, so neither is returned.
 *
 * Internal read: payroll and the month report gate Scheduling, tips gate
 * attendance extras before calling. An empty list means no recorded work,
 * never a schedule fallback.
 *
 * Runs on the caller's `Tx`; the tenant context and RLS are the caller's.
 */
export async function listWorkedIntervals(
  tx: Tx,
  businessId: string,
  q: { from: Date; to: Date; locationId?: string; employeeId?: string },
): Promise<WorkedInterval[]> {
  const { rows } = await tx.execute(sql`
    select employee_id, shift_id,
      extract(epoch from clocked_in_at) as start_at,
      extract(epoch from clocked_out_at) as end_at
    from attendance.time_entry
    where business_id = ${businessId}
      ${q.locationId === undefined ? sql.empty() : sql`and location_id = ${q.locationId}`}
      ${q.employeeId === undefined ? sql.empty() : sql`and employee_id = ${q.employeeId}`}
      and status = 'closed'
      and clocked_in_at < ${q.to.toISOString()}::timestamptz
      and clocked_out_at > ${q.from.toISOString()}::timestamptz
    order by clocked_in_at, id
  `);
  return rows.map((row) => ({
    employeeId: String(row.employee_id),
    shiftId: row.shift_id === null ? null : String(row.shift_id),
    start: new Date(Number(row.start_at) * 1000),
    end: new Date(Number(row.end_at) * 1000),
  }));
}

/**
 * Whether anyone is still clocked in at `locationId` with a clock-in before
 * `to`: an open entry has no end yet, so it reaches into any window ending
 * after its clock-in. Payroll refuses to close such a period (ADR 0041).
 * Whatever the attendance access, like the entries themselves.
 */
export async function hasOpenEntry(
  tx: Tx,
  businessId: string,
  q: { to: Date; locationId: string },
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from attendance.time_entry
    where business_id = ${businessId}
      and location_id = ${q.locationId}
      and status = 'open'
      and clocked_in_at < ${q.to.toISOString()}::timestamptz
    limit 1
  `);
  return rows.length > 0;
}

/**
 * Who is still clocked in at `locationId` with a clock-in before `to`, the
 * same predicate as `hasOpenEntry`: the tip pool (§3b.7) names them, because
 * their hours are not known yet and a split without them would be wrong.
 */
export async function listOpenEntryEmployees(
  tx: Tx,
  businessId: string,
  q: { to: Date; locationId: string },
): Promise<string[]> {
  const { rows } = await tx.execute(sql`
    select distinct employee_id from attendance.time_entry
    where business_id = ${businessId}
      and location_id = ${q.locationId}
      and status = 'open'
      and clocked_in_at < ${q.to.toISOString()}::timestamptz
  `);
  return rows.map((row) => String(row.employee_id));
}
