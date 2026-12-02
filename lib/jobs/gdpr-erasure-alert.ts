import { and, asc, eq, isNull, lt } from 'drizzle-orm';
import { db, pool, withTenantContext } from '../../db/client';
import { business, gdprErasureRequests } from '../../db/schema';
import { DAY_MS } from '../dates';
import { alertOwner } from './platform-alert';

// Article 17 gives 30 days; the alert fires five days early
// (the project documentation §2.5).
export const ERASURE_ALERT_DAYS = 25;
const SCAN_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type OverdueErasureRequest = {
  businessId: string;
  requestId: string;
  requestedAt: string;
};

/**
 * Open requests past the alert age, across every tenant. `business` is the
 * global tenant root and carries no RLS, so the scan reads the ids there and
 * then enters each tenant's context for its own rows — a cross-tenant sweep of
 * `gdpr_erasure_requests` would return nothing under FORCE ROW LEVEL SECURITY.
 *
 * One transaction per tenant, four times a day and at each worker start.
 * Deriving the alert from the table rather than from a job queued at request
 * time is deliberate: a legal deadline must not depend on a job surviving 25
 * days of queue retention.
 */
export async function findOverdueErasureRequests(now = new Date()): Promise<OverdueErasureRequest[]> {
  if (pool.ending) return [];
  const cutoff = new Date(now.getTime() - ERASURE_ALERT_DAYS * DAY_MS);
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));

  const overdue: OverdueErasureRequest[] = [];
  for (const { id } of businesses) {
    // Shutdown drains the current transaction. The next worker scans every tenant again.
    if (pool.ending) break;
    const rows = await withTenantContext(id, (tx) => tx
      .select({ id: gdprErasureRequests.id, requestedAt: gdprErasureRequests.requestedAt })
      .from(gdprErasureRequests)
      .where(and(
        eq(gdprErasureRequests.businessId, id),
        isNull(gdprErasureRequests.fulfilledAt),
        // A withdrawn request is cancelled, not open; without this it would
        // alert forever on exactly the mistake it exists to undo.
        isNull(gdprErasureRequests.withdrawnAt),
        lt(gdprErasureRequests.requestedAt, cutoff),
      ))
      .orderBy(asc(gdprErasureRequests.requestedAt), asc(gdprErasureRequests.id)));
    for (const row of rows) {
      overdue.push({ businessId: id, requestId: row.id, requestedAt: row.requestedAt.toISOString() });
    }
  }
  return overdue;
}

/** One alert line per overdue request. Ids only — the alert carries no personal data. */
export async function runErasureAlertScan(now = new Date()): Promise<OverdueErasureRequest[]> {
  const overdue = await findOverdueErasureRequests(now);
  for (const request of overdue) {
    process.stderr.write(
      `gdpr_erasure_request_overdue business=${request.businessId} request=${request.requestId} requested_at=${request.requestedAt}\n`,
    );
    await alertOwner(
      `GDPR erasure request overdue (25+ days): business=${request.businessId} request=${request.requestId} requested_at=${request.requestedAt}`,
    );
  }
  return overdue;
}

/**
 * Runs once at start as well as on the interval: the worker restarts on every
 * deploy, often more than once in six hours, so an interval alone might never
 * report an overdue request before its deadline. Each start therefore repeats
 * the alert for a request still open. Unref'd so the scan never holds the
 * worker open during a graceful shutdown.
 */
export function startErasureAlertScans(): void {
  const scan = () => void runErasureAlertScan().catch(() => process.stderr.write('gdpr_erasure_alert_scan_failed\n'));
  scan();
  setInterval(scan, SCAN_INTERVAL_MS).unref();
}
