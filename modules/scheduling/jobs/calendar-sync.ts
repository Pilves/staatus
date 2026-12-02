import { withTenantContext } from '@/db/client';
import { enqueuePrivateCalendarSyncs } from '../server/calendar/private-calendar';
import { syncPeriodCalendar } from '../server/calendar/sync';

/**
 * Consumer for the `scheduling-calendar-sync` queue
 * (the project documentation §3.5).
 *
 * Registered from `scheduling-publish.ts`, which owns the queue names and the
 * payload contract; the split keeps the publish job module free of any
 * dependency on the calendar module's internals.
 *
 * Silent on success — `tests/password-reset-queue.test.ts` runs the real
 * worker entrypoint and requires zero bytes of output for a job that worked.
 * A throw is the only signal pg-boss retries on, with the exponential backoff
 * the queue was created with (migration 0011).
 */
export async function runCalendarSyncJob(job: { businessId: string; periodId: string }): Promise<void> {
  // Queue personal updates independently: a team-calendar failure must not block them.
  await withTenantContext(job.businessId, (tx) => enqueuePrivateCalendarSyncs(tx, job.businessId));
  const outcome = await syncPeriodCalendar(job.businessId, job.periodId);
  // A colour save can enqueue while the current run still holds its old
  // snapshot. A successful job would discard that newer state permanently.
  if (outcome.status === 'locked') throw new Error('calendar_sync_locked');
}
