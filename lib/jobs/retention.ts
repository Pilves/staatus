import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm';
import { db, pool, withTenantContext } from '../../db/client';
import { business, demoRequest, gdprErasureRequests, joinRequest, workspaceSignup } from '../../db/schema';
import { anonymiseSubject } from '../gdpr/anonymise';
import { logAdminFailure } from '../logging-core';
import { JOIN_REQUEST_DAYS } from '../people/join-link';

const HOUR_MS = 3_600_000;
const DEFAULT_INTERVAL_HOURS = 24;

/**
 * Bounds one run. A tenant that has never been swept can hold years of rows,
 * and one unbounded statement would hold write locks on `employee` and
 * `notification_log` for as long as it takes; the next run picks up the rest.
 */
const BATCH = 200;

export type RetentionSweep = {
  businessId: string;
  anonymisedEmployeeIds: string[];
  notificationsDeleted: number;
  invitationsDeleted: number;
  pushSubscriptionsDeleted: number;
};

function scanIntervalMs(): number {
  const hours = Number(process.env.RETENTION_SCAN_INTERVAL_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_INTERVAL_HOURS) * HOUR_MS;
}

/**
 * One tenant's sweep (the project documentation §2.5 "Retention").
 *
 * "Beyond retention" is the *latest* thing we know about the person — their
 * last shift end, last leave, last availability edit, last clock-out, or
 * failing all of those the day their record was created — falling before the
 * cutoff. Every module that records activity belongs in that list or someone
 * who is plainly still working gets anonymised. `greatest`
 * ignores nulls, so a person with no history at all is measured from
 * `created_at` and is never anonymised on the day they are hired.
 *
 * "No longer active" is `employee.user_id is null`: the schema has no active
 * flag and no end date, and the null link is what it does record about someone
 * who left ("null after a worked-then-left person's login is revoked, history
 * retained" — `db/schema/public.ts`). Anyone who can still sign in is skipped
 * whatever their last shift says.
 *
 * An employee who already has a live `gdpr_erasure_requests` row is skipped:
 * either it is fulfilled and they are anonymised already, or it is an open
 * subject request the owner owns and the 25-day alert chases. That is what
 * makes the sweep idempotent — the second run finds nobody rather than logging
 * again. A withdrawn request was cancelled, so it does not shield anyone from
 * retention.
 */
async function sweepBusiness(
  businessId: string,
  retentionWeeks: number,
  now: Date,
): Promise<RetentionSweep> {
  const cutoff = new Date(now.getTime() - retentionWeeks * 7 * 24 * HOUR_MS);

  return withTenantContext(businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select e.id
      from public.employee e
      where e.business_id = ${businessId}
        and e.user_id is null
        and not exists (
          select 1 from scheduling.gdpr_erasure_requests g
          where g.employee_id = e.id and g.business_id = e.business_id
            and g.withdrawn_at is null
        )
        and greatest(
          e.created_at,
          (select max(upper(s.time_range))
             from scheduling.shift_assignment a
             join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
            where a.employee_id = e.id and a.business_id = e.business_id),
          (select max((l.end_date + 1)::timestamptz)
             from scheduling.leave_request l
            where l.employee_id = e.id and l.business_id = e.business_id),
          (select max(greatest((x.exception_date + 1)::timestamptz, x.created_at))
             from scheduling.availability_exception x
            where x.employee_id = e.id and x.business_id = e.business_id),
          (select max(t.created_at)
             from scheduling.availability_template t
            where t.employee_id = e.id and t.business_id = e.business_id),
          (select max(coalesce(te.clocked_out_at, te.clocked_in_at))
             from attendance.time_entry te
            where te.employee_id = e.id and te.business_id = e.business_id)
        ) < ${cutoff}::timestamptz
      order by e.id
      limit ${BATCH}
    `);

    const anonymisedEmployeeIds = rows.map((row) => String(row.id));
    for (const employeeId of anonymisedEmployeeIds) {
      await anonymiseSubject(tx, businessId, employeeId);
    }
    if (anonymisedEmployeeIds.length > 0) {
      // The legal record §2.5 requires, one row per person. `requested_by_user_id`
      // is null because no subject asked: that null is how a retention erasure is
      // told apart from a request an owner filed, which always carries its user.
      //
      // One live row per employee is a constraint, and the select that chose
      // these ids ran earlier in this transaction: an owner filing a subject
      // request in between, or a second worker sweeping the same tenant, would
      // otherwise turn this insert into a 23505 and lose the whole batch. The
      // conflicting row IS the legal record for that person, so skipping is
      // the right answer — the anonymisation above already happened either way.
      await tx.insert(gdprErasureRequests).values(
        anonymisedEmployeeIds.map((employeeId) => ({
          businessId,
          employeeId,
          requestedAt: now,
          fulfilledAt: now,
          requestedByUserId: null,
        })),
      ).onConflictDoNothing({ target: gdprErasureRequests.employeeId, where: isNull(gdprErasureRequests.withdrawnAt) });
    }

    // `notification_log` is delivery bookkeeping, not an employment record, so
    // nothing needs it to stay queryable once it is past retention — it is
    // deleted rather than anonymised.
    const deleted = await tx.execute(sql`
      delete from scheduling.notification_log
      where business_id = ${businessId}
        and id in (
          select id from scheduling.notification_log
          where business_id = ${businessId} and created_at < ${cutoff}::timestamptz
          order by created_at
          limit ${BATCH}
        )
    `);

    // A spent invitation — accepted, revoked or expired — is the same kind of
    // bookkeeping and holds an email address, so it goes the same way (§2.5).
    // A live one is never touched, however old the tenant's cutoff makes it.
    const invitationsDeleted = await tx.execute(sql`
      delete from scheduling.employee_invitation
      where business_id = ${businessId}
        and id in (
          select id from scheduling.employee_invitation
          where business_id = ${businessId}
            and created_at < ${cutoff}::timestamptz
            and (accepted_at is not null or revoked_at is not null or expires_at < now())
          order by created_at
          limit ${BATCH}
        )
    `);

    // A push subscription that has not delivered since the cutoff is a device
    // nobody uses any more; it is a token, not a record, so it goes.
    const pushDeleted = await tx.execute(sql`
      delete from scheduling.push_subscription
      where business_id = ${businessId}
        and coalesce(last_success_at, created_at) < ${cutoff}::timestamptz
    `);

    return {
      businessId,
      anonymisedEmployeeIds,
      notificationsDeleted: deleted.rowCount ?? 0,
      invitationsDeleted: invitationsDeleted.rowCount ?? 0,
      pushSubscriptionsDeleted: pushDeleted.rowCount ?? 0,
    };
  });
}

const ACCOUNT_REQUEST_MONTHS = 12;

/** Account requests, handled or not, are kept for 12 months (§2.5). Platform data outside tenant RLS. */
export async function purgeAccountRequests(now = new Date()): Promise<number> {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - ACCOUNT_REQUEST_MONTHS);
  const deleted = await db.delete(demoRequest).where(lt(demoRequest.createdAt, cutoff));
  return deleted.rowCount ?? 0;
}

/**
 * Every tenant, one transaction each. `business` is the tenant root and carries
 * no RLS, so the retention window is read there and each sweep then enters its
 * own tenant context — a cross-tenant statement returns zero rows under FORCE
 * ROW LEVEL SECURITY and would read as "nothing to retire".
 *
 * Silent when there is nothing to do; one stderr line per tenant that fails, so
 * one broken tenant does not stop the rest.
 */
export async function runRetentionScan(now = new Date()): Promise<RetentionSweep[]> {
  const businesses = await db
    .select({ id: business.id, retentionWeeks: business.dataRetentionWeeks })
    .from(business)
    .orderBy(asc(business.id));

  // The database check `business_data_retention_weeks_ck` already rejects less
  // than 4. This guard covers rows written before it and a future removal of the
  // constraint (the floor matches the check).
  const RETENTION_FLOOR = 4;

  // Platform data, not a tenant's: account requests go 12 months after they
  // arrive, handled or not (§2.5).
  try {
    await purgeAccountRequests(now);
    await db.delete(workspaceSignup).where(lt(workspaceSignup.expiresAt, now));
  } catch {
    if (!pool.ending) process.stderr.write('retention_account_requests_failed\n');
  }

  const swept: RetentionSweep[] = [];
  for (const row of businesses) {
    // A shutdown ends the pool mid-scan: stop quietly, the next start finishes the rest.
    if (pool.ending) break;
    try {
      await withTenantContext(row.id, tx => tx.execute(sql`delete from scheduling.calendar_history where business_id=${row.id} and last_seen_at < ${new Date(now.getTime() - 8 * 24 * HOUR_MS)}`));
    } catch {
      if (pool.ending) break;
      process.stderr.write(`calendar_history_cleanup_failed business=${row.id}\n`);
    }
    // A join request nobody handled is someone's name and address with no
    // employment behind it: it goes after 30 days, whatever the tenant's
    // retention window (ADR 0060).
    try {
      await withTenantContext(row.id, tx => tx.delete(joinRequest).where(and(eq(joinRequest.businessId, row.id),
        lt(joinRequest.createdAt, new Date(now.getTime() - JOIN_REQUEST_DAYS * 24 * HOUR_MS)))));
    } catch {
      if (pool.ending) break;
      process.stderr.write(`join_request_cleanup_failed business=${row.id}\n`);
    }
    if (row.retentionWeeks < RETENTION_FLOOR) {
      logAdminFailure('retentionFloorSkip');
      continue;
    }
    try {
      const sweep = await sweepBusiness(row.id, row.retentionWeeks, now);
      if (sweep.anonymisedEmployeeIds.length > 0 || sweep.notificationsDeleted > 0
        || sweep.invitationsDeleted > 0 || sweep.pushSubscriptionsDeleted > 0) swept.push(sweep);
    } catch {
      if (pool.ending) break;
      process.stderr.write(`retention_scan_failed business=${row.id}\n`);
    }
  }
  return swept;
}

/**
 * Runs once at start as well as on the interval: the worker restarts on every
 * deploy, and a day-long interval alone never fires on a host that deploys
 * more often than that, so nothing past retention would ever be swept or
 * purged. Both passes are idempotent, so an early run costs nothing. Unref'd
 * so the scan never holds the worker open during a graceful shutdown.
 */
export function startRetentionScans(scan: () => Promise<unknown> = runRetentionScan): void {
  const run = () => void scan().catch(() => { if (!pool.ending) process.stderr.write('retention_scan_failed\n'); });
  run();
  setInterval(run, scanIntervalMs()).unref();
}
