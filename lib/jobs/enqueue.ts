import { sql } from 'drizzle-orm';
import type { withTenantContext } from '../../db/client';

export type TenantTransaction = Parameters<Parameters<typeof withTenantContext>[1]>[0];

/**
 * Schema 42's standard queue layout: inserts a job row inside the caller's
 * transaction, without private driver access, by copying the named queue's
 * own retry/expiry options rather than hardcoding them
 * (the project documentation §3). Shared by every queue-based job file
 * — `owner-invitation.ts`, `telegram.ts`, `scheduling-publish.ts` — so the
 * insert mechanics live in one place. Not used by `platform-alert.ts`, which
 * sends directly with no queue involved. `delaySeconds` holds the job back; 0
 * is pg-boss's own default, `now`. Retention counts from the start, as
 * pg-boss's own send does, or its sweep deletes a job held back longer than the
 * queue's retention (30 days for a monthly message) before it ever runs.
 */
export async function enqueueJob(tx: TenantTransaction, queue: string, payload: unknown, delaySeconds = 0): Promise<string> {
  const result = await tx.execute<{ id: string }>(sql`
    INSERT INTO pgboss.job (
      name, data, retry_limit, retry_delay, retry_backoff, retry_delay_max,
      expire_seconds, keep_until, deletion_seconds, policy, start_after
    )
    SELECT name, ${JSON.stringify(payload)}::jsonb, retry_limit, retry_delay,
      retry_backoff, retry_delay_max, expire_seconds,
      clock_timestamp() + retention_seconds * interval '1 second' + ${delaySeconds} * interval '1 second', deletion_seconds, policy,
      now() + ${delaySeconds} * interval '1 second'
    FROM pgboss.queue
    WHERE name = ${queue} AND policy = 'standard'
      AND partition = false AND notify = false AND table_name = 'job_common'
      AND (SELECT version FROM pgboss.version) = 42
    RETURNING id
  `);
  const row = result.rows[0];
  if (!row) throw new Error('enqueue_job_queue_unavailable');
  return row.id;
}
