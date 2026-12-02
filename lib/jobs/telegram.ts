import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { leftBy } from '@/lib/people/left';
import { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { MAX_MESSAGE_LENGTH, sendTelegramMessage } from '../telegram/api';
import { recordDeliveryOutcome } from '../notifications/delivery';
import { enqueueJob, type TenantTransaction } from './enqueue';

export const TELEGRAM_DELIVER_QUEUE = 'telegram-deliver';

/**
 * Delivery payload, version 2 (ADR 0015).
 *
 * v1 was `{ chatId, text }` and is still accepted: `logId` and
 * `businessId` are optional, so a job queued before this change still
 * delivers, it simply has no row to report back to. Extending the contract is
 * how it is versioned — v1 never becomes invalid.
 *
 * `chatId` is resolved by `enqueueNotification` — a job only
 * reaches this queue for a linked account, so an unlinked one logs
 * `pending_link` and is never enqueued
 * (the project documentation §3.7).
 */
export const telegramDeliveryJobSchema = z.object({
  chatId: z.number().int().safe(),
  text: z.string().min(1).max(MAX_MESSAGE_LENGTH),
  /** The `notification_log` row this delivery answers for. */
  logId: z.string().uuid().optional(),
  /** Tenant of that row: the worker updates it under its own RLS context. */
  businessId: z.string().uuid().optional(),
}).strict()
  // Half a target is not a v1 payload, it is a v2 payload that lost a field —
  // and it would silently deliver without ever recording the outcome.
  .refine((job) => (job.logId === undefined) === (job.businessId === undefined));
export type TelegramDeliveryJob = z.infer<typeof telegramDeliveryJobSchema>;

let worker: Promise<PgBoss> | undefined;

/**
 * Enqueues inside the caller's transaction, so the `notification_log` row and
 * its delivery job commit together or not at all. Same standard-queue insert
 * as `owner-invitation.ts` — via the shared `enqueueJob` helper.
 */
export async function enqueueTelegramDelivery(tx: TenantTransaction, data: TelegramDeliveryJob): Promise<string> {
  try {
    const payload = telegramDeliveryJobSchema.parse(data);
    return await enqueueJob(tx, TELEGRAM_DELIVER_QUEUE, payload);
  } catch {
    throw new Error('telegram_queue_unavailable');
  }
}

/**
 * Handler body. Throws a fixed code so pg-boss retries without storing the
 * token, and records the outcome on the `notification_log` row the payload
 * points at (ADR 0015).
 *
 * `attempt` is the job's own retry metadata. pg-boss re-queues a failure while
 * `retry_count < retry_limit` and marks it `failed` once they are equal, so
 * the attempt where they are equal is the last one — the only moment at which
 * `failed` is true rather than premature. Without the metadata (a direct call,
 * or a v1 payload) a failure is left for the next attempt to settle.
 */
export async function deliverTelegramMessage(
  data: unknown,
  attempt?: { retryCount: number; retryLimit: number },
): Promise<void> {
  const payload = telegramDeliveryJobSchema.parse(data);
  if (payload.businessId && payload.logId) {
    const businessId = payload.businessId;
    const logId = payload.logId;
    const left = await withTenantContext(businessId, async tx => (await tx.execute(sql`select 1 from scheduling.notification_log n
      join public.employee e on e.business_id=n.business_id and e.user_id=n.recipient_user_id
      where n.business_id=${businessId} and n.id=${logId} and ${leftBy('e', sql`now()`)}`)).rows.length > 0);
    if (left) { await recordDeliveryOutcome(payload, 'failed'); return; }
  }
  try {
    await sendTelegramMessage(payload.chatId, payload.text);
  } catch (error) {
    if (attempt && attempt.retryCount >= attempt.retryLimit) {
      // `sendTelegramMessage` throws fixed codes only, so the class is safe to keep.
      await recordDeliveryOutcome(payload, 'failed',
        error instanceof Error && error.message === 'telegram_not_configured' ? 'unconfigured' : 'transport');
    }
    throw error;
  }
  await recordDeliveryOutcome(payload, 'sent');
}

export async function startTelegramWorker(): Promise<PgBoss> {
  if (worker) return worker;
  worker = (async () => {
    if (!process.env.DATABASE_URL) throw new Error('missing_jobs_database');
    const boss = new PgBoss({
      connectionString: process.env.DATABASE_URL,
      migrate: false,
      createSchema: false,
      schedule: false,
      supervise: true,
      useListenNotify: false,
      reindex: false,
      persistQueueStats: false,
      persistWarnings: false,
      connectionTimeoutMillis: 10_000,
    });
    boss.on('error', () => process.stderr.write('telegram_queue_error\n'));
    boss.on('warning', () => process.stderr.write('telegram_queue_warning\n'));
    try {
      await boss.start();
      // `includeMetadata` is what makes a terminal failure knowable: the
      // handler needs the job's retry count to tell the last attempt from a
      // retry that will come round again.
      await boss.work(TELEGRAM_DELIVER_QUEUE, {
        batchSize: 1, pollingIntervalSeconds: 2, includeMetadata: true,
      }, async (jobs) => {
        for (const job of jobs) await deliverTelegramMessage(job.data, job);
      });
      return boss;
    } catch {
      await boss.stop().catch(() => {});
      throw new Error('telegram_worker_start_failed');
    }
  })().catch(() => {
    worker = undefined;
    throw new Error('telegram_worker_start_failed');
  });
  return worker;
}

export async function stopTelegramJobs(): Promise<void> {
  const active = worker;
  worker = undefined;
  if (active) await (await active).stop({ graceful: true, timeout: 120_000 });
}
