import { asc, sql } from 'drizzle-orm';
import { db, withTenantContext } from '../../../db/client';
import { business } from '../../../db/schema/index';
import { AUTO_CLOSE_AFTER_HOURS } from '../server/limits';
export { AUTO_CLOSE_AFTER_HOURS } from '../server/limits';

// The one job the attendance module runs (`docs/design/time-and-attendance.md`
// §4 "Jobs"). Somebody who forgets to clock out leaves an entry open forever,
// and an open entry has no hours: it is in no report and no total until a
// manager notices. Closing it at a known instant turns a silent gap into a row
// the manager can see and correct.
//
// An interval scan rather than a pg-boss queue, like `retention.ts`: nothing
// enqueues it, the condition is a property of the table at any moment, and a
// job that had to survive 16 h of queue retention would be the fragile part.

const HOUR_MS = 3_600_000;
const SCAN_INTERVAL_MS = HOUR_MS;

/** The system author of every row this job writes; no user performs it. */
const AUTO_CLOSE_REASON = 'auto_close_16h';

/**
 * Bounds one run, like the retention sweep: a tenant whose tablet broke for a
 * month can hold hundreds of open entries, and one unbounded statement would
 * hold write locks on `time_entry` for as long as it takes. The next run,
 * an hour later, picks up the rest.
 */
const BATCH = 200;

export type AutoCloseSweep = {
  businessId: string;
  closedEntryIds: string[];
};

/**
 * One tenant's sweep.
 *
 * The clock-out is the scheduled end when the entry has one — the employee
 * almost certainly left when their shift did, and a manager correcting it
 * starts from the likeliest instant — and otherwise the threshold itself, so
 * an unscheduled entry is never credited with more than 16 h. The scheduled
 * end is only used when it falls after the clock-in: somebody clocking in
 * after their shift ended would otherwise produce a clock-out before the
 * clock-in, which `time_entry_clocked_out_after_in_ck` refuses and which would
 * lose the whole batch.
 *
 * One statement, so the entry and its audit row are written together: an entry
 * this job closed without the `auto_close` correction explaining it would look
 * to the manager like hours the employee claimed.
 *
 * `for update` locks the rows it chose for the rest of the transaction — a
 * manager correcting the same entry through `modules/attendance/server/corrections.ts`
 * takes the same lock, so one of the two waits rather than both recording a
 * "before" that never happened.
 *
 * The module gate is deliberately not consulted: an open entry outlives the
 * tenant's `business_modules` row, and an entry left open forever because the
 * module was switched off after it was written is the failure this job exists
 * to prevent.
 */
async function sweepBusiness(businessId: string, now: Date): Promise<AutoCloseSweep> {
  const cutoff = new Date(now.getTime() - AUTO_CLOSE_AFTER_HOURS * HOUR_MS);

  return withTenantContext(businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      with due as (
        select id, clocked_in_at, scheduled_end_at
        from attendance.time_entry
        where business_id = ${businessId}
          and status = 'open'
          and clocked_in_at < ${cutoff}::timestamptz
        order by clocked_in_at
        limit ${BATCH}
        for update
      ), closed as (
        update attendance.time_entry e
        set status = 'closed',
            clocked_out_at = case
              when due.scheduled_end_at is not null and due.scheduled_end_at > due.clocked_in_at
                then due.scheduled_end_at
              else due.clocked_in_at + make_interval(hours => ${AUTO_CLOSE_AFTER_HOURS})
            end
        from due
        where e.id = due.id and e.business_id = ${businessId}
        returning e.id, e.clocked_in_at, e.clocked_out_at
      )
      insert into attendance.time_entry_correction (
        business_id, time_entry_id, kind, corrected_by_user_id, reason,
        before_clocked_in_at, before_clocked_out_at, before_status,
        after_clocked_in_at, after_clocked_out_at, after_status
      )
      select ${businessId}, closed.id, 'auto_close', null, ${AUTO_CLOSE_REASON},
             closed.clocked_in_at, null, 'open',
             closed.clocked_in_at, closed.clocked_out_at, 'closed'
      from closed
      returning time_entry_id
    `);

    return { businessId, closedEntryIds: rows.map((row) => String(row.time_entry_id)) };
  });
}

/**
 * Every tenant, one transaction each. `business` is the tenant root and carries
 * no RLS, so the ids are read there and each sweep then enters its own tenant
 * context — a cross-tenant statement returns zero rows under FORCE ROW LEVEL
 * SECURITY and would read as "nothing to close".
 *
 * Silent when there is nothing to do; one stderr line per tenant that fails, so
 * one broken tenant does not stop the rest.
 */
export async function runAutoCloseScan(now = new Date()): Promise<AutoCloseSweep[]> {
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));

  const swept: AutoCloseSweep[] = [];
  for (const { id } of businesses) {
    try {
      const sweep = await sweepBusiness(id, now);
      if (sweep.closedEntryIds.length > 0) swept.push(sweep);
    } catch {
      // lib/logging.ts is server-only (Next.js RSC guard); the worker runs as a
      // plain Node.js process and cannot import it. Write directly to stderr.
      process.stderr.write(`attendance_auto_close_failed business=${id}\n`);
    }
  }
  return swept;
}

/** Unref'd so the scan never holds the worker open during a graceful shutdown. */
export function startAutoCloseScans(): void {
  setInterval(() => {
    void runAutoCloseScan().catch(() => process.stderr.write('attendance_auto_close_failed\n'));
  }, SCAN_INTERVAL_MS).unref();
}
