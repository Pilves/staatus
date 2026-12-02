import type { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { runCalendarSyncJob } from './calendar-sync';
import { notifyPublishedSchedule } from '../server/notifications/publish-notify';
import { enqueueJob, type TenantTransaction } from '../../../lib/jobs/enqueue';

export const PUBLISH_NOTIFY_QUEUE = 'scheduling-publish-notify';
export const CALENDAR_SYNC_QUEUE = 'scheduling-calendar-sync';

/**
 * Ids only. The handlers read the period back under tenant context when they
 * deliver : a payload carrying shifts or employees would be a copy of the
 * schedule that is stale the moment a retry runs it, and personal data sitting
 * in `pgboss.job` outside the tenant policy.
 */
export const schedulingPublishJobSchema = z.object({
  businessId: z.string().uuid(),
  periodId: z.string().uuid(),
}).strict();
export type SchedulingPublishJob = z.infer<typeof schedulingPublishJobSchema>;

/**
 * Same standard-queue insert as the owner invitation and telegram jobs, via
 * the shared `enqueueJob` helper, inside the caller's transaction. A missing
 * queue throws immediately, aborting the transaction — a partially enqueued
 * publish would be a schedule delivered over one channel and not the other.
 */
async function enqueue(
  tx: TenantTransaction,
  queue: string,
  data: SchedulingPublishJob,
  code: string,
  delaySeconds = 0,
): Promise<string> {
  try {
    return await enqueueJob(tx, queue, schedulingPublishJobSchema.parse(data), delaySeconds);
  } catch {
    throw new Error(code);
  }
}

/**
 * How long a republish's change alerts wait (§3.7): a manager fixing a
 * schedule again within it sends one alert, merged, instead of one per publish.
 */
export const CHANGE_ALERT_HOLD_SECONDS = 300;

/**
 * Enqueues both publish consumers in the caller's transaction, so a job can
 * never exist for a publish that rolled back — and publish never waits on
 * delivery (§3.1 step 4, AGENTS.md "Notifications and calendar sync").
 * Only a republish's alerts are held; the calendar never waits.
 */
export async function enqueuePublishJobs(
  tx: TenantTransaction,
  data: SchedulingPublishJob,
  republish = false,
): Promise<string[]> {
  const code = 'scheduling_publish_queue_unavailable';
  return [
    await enqueue(tx, PUBLISH_NOTIFY_QUEUE, data, code, republish ? CHANGE_ALERT_HOLD_SECONDS : 0),
    await enqueue(tx, CALENDAR_SYNC_QUEUE, data, code),
  ];
}

/**
 * Calendar sync on its own, for "retry all failed" (§3.5). Notifications are
 * not re-sent: nothing about the schedule changed, only what Google holds.
 */
export async function enqueueCalendarSync(
  tx: TenantTransaction,
  data: SchedulingPublishJob,
): Promise<string> {
  return enqueue(tx, CALENDAR_SYNC_QUEUE, data, 'calendar_sync_queue_unavailable');
}

/**
 * Notifications are delivered by the notify consumer; the calendar
 * queue is drained by its own handler. Both exist so neither queue grows a
 * backlog that expires.
 *
 * Silent on success: the worker writes only when something fails — asserted by
 * tests/password-reset-queue.test.ts, which runs the real entrypoint and
 * requires zero bytes of output for a job that worked. A payload the consumer
 * cannot use is reported and dropped, never retried: it will not become valid.
 */
export async function registerSchedulingPublishHandlers(boss: PgBoss): Promise<void> {
  for (const queue of [PUBLISH_NOTIFY_QUEUE, CALENDAR_SYNC_QUEUE]) {
    await boss.work(queue, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
      for (const job of jobs) {
        const payload = schedulingPublishJobSchema.safeParse(job.data);
        if (!payload.success) {
          process.stderr.write(`${queue} invalid_payload\n`);
          continue;
        }
        if (queue === PUBLISH_NOTIFY_QUEUE) await notifyPublishedSchedule(payload.data);
        if (queue === CALENDAR_SYNC_QUEUE) await runCalendarSyncJob(payload.data);
      }
    });
  }
}
