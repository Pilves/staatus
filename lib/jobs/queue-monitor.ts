import { pool } from '../../db/client';
import { alertOwner } from './platform-alert';

/**
 * Worker self-monitoring: a heartbeat for /api/health/worker and a
 * scan of pg-boss for jobs that failed for good or sit unprocessed. Reads
 * `pgboss.job` counts per queue only — never `data` or `output`, which can
 * carry addresses or provider errors — so alert text holds queue names and
 * numbers and nothing else.
 *
 * Every minute: queues delete a failed job an hour after it fails
 * (`deletion_seconds` 3600), so the scan must run well inside that.
 */
export const MONITOR_INTERVAL_MS = 60_000;
/** One alert per queue and kind per hour; failures in between are summed into the next. */
export const ALERT_COOLDOWN_MS = 3_600_000;
/** Ready jobs are polled every 2 s, so one still waiting after this means nobody is working the queue. */
export const STALL_MINUTES = 15;
export const WORKER_HEARTBEAT_NAME = 'worker';

export type QueueFinding =
  | { kind: 'failed'; queue: string; count: number }
  | { kind: 'stalled'; queue: string; count: number; oldestMinutes: number };

type Pending = { kind: QueueFinding['kind']; queue: string; lastSentAt: number; count: number; oldestMinutes: number };
export type AlertState = Map<string, Pending>;

function message({ kind, queue, count, oldestMinutes }: Pending): string {
  return kind === 'failed'
    ? `Staatus worker: ${count} job(s) in queue ${queue} failed permanently after all retries.`
    : `Staatus worker: queue ${queue} has ${count} job(s) waiting over ${STALL_MINUTES} min (oldest ${oldestMinutes} min). Processing may be stalled.`;
}

/**
 * No I/O: which alerts to send now, given this scan's findings and `state`,
 * which it updates.
 * Failures are events and accumulate until the queue's cooldown allows a
 * message; a stall is a condition, so each scan replaces it and a queue that
 * drained stops being pending. The first finding for a queue alerts at once.
 */
export function decideAlerts(findings: QueueFinding[], state: AlertState, now: number): string[] {
  for (const pending of state.values()) {
    if (pending.kind === 'stalled') pending.count = 0;
  }
  for (const finding of findings) {
    const key = `${finding.kind}:${finding.queue}`;
    const pending = state.get(key)
      ?? { kind: finding.kind, queue: finding.queue, lastSentAt: -Infinity, count: 0, oldestMinutes: 0 };
    if (finding.kind === 'failed') {
      pending.count += finding.count;
    } else {
      pending.count = finding.count;
      pending.oldestMinutes = finding.oldestMinutes;
    }
    state.set(key, pending);
  }
  const alerts: string[] = [];
  for (const pending of state.values()) {
    if (pending.count === 0 || now - pending.lastSentAt < ALERT_COOLDOWN_MS) continue;
    alerts.push(message(pending));
    pending.lastSentAt = now;
    if (pending.kind === 'failed') pending.count = 0;
  }
  return alerts;
}

/**
 * Failed jobs completed in `(since, until]` and ready jobs waiting past the
 * stall threshold. `until` trails the database clock by a minute so a failure
 * stamped just before the scan but committed just after it is still counted
 * next time; it becomes the next scan's `since`. Without a `since` (the first
 * scan after start) only the window is established, so a restart does not
 * replay failures an earlier process already reported.
 */
export async function readQueueFindings(since: Date | null): Promise<{ findings: QueueFinding[]; until: Date }> {
  const { rows: [{ until }] } = await pool.query<{ until: Date }>(
    "select now() - interval '1 minute' as until",
  );
  const findings: QueueFinding[] = [];
  if (since) {
    const failed = await pool.query<{ name: string; count: number }>(
      `select name, count(*)::int as count from pgboss.job
       where state = 'failed' and completed_on > $1 and completed_on <= $2
       group by name order by name`,
      [since, until],
    );
    for (const row of failed.rows) findings.push({ kind: 'failed', queue: row.name, count: row.count });
  }
  const stalled = await pool.query<{ name: string; count: number; oldest: number }>(
    `select name, count(*)::int as count,
       floor(extract(epoch from now() - min(start_after)) / 60)::int as oldest
     from pgboss.job
     where state in ('created', 'retry') and start_after < now() - make_interval(mins => $1)
     group by name order by name`,
    [STALL_MINUTES],
  );
  for (const row of stalled.rows) {
    findings.push({ kind: 'stalled', queue: row.name, count: row.count, oldestMinutes: row.oldest });
  }
  return { findings, until };
}

/** Stamped on the database clock, which is also the clock the health route compares against. */
export async function writeHeartbeat(): Promise<void> {
  await pool.query(
    `insert into worker_heartbeat (name, seen_at) values ($1, now())
     on conflict (name) do update set seen_at = excluded.seen_at`,
    [WORKER_HEARTBEAT_NAME],
  );
}

export function createQueueMonitor(send: (text: string) => Promise<void> = alertOwner) {
  const state: AlertState = new Map();
  let since: Date | null = null;
  return async function tick(now = Date.now()): Promise<void> {
    await writeHeartbeat().catch(() => process.stderr.write('worker_heartbeat_write_failed\n'));
    try {
      const scan = await readQueueFindings(since);
      since = scan.until;
      for (const text of decideAlerts(scan.findings, state, now)) {
        process.stderr.write(`queue_monitor_alert ${text}\n`);
        await send(text);
      }
    } catch {
      process.stderr.write('queue_monitor_scan_failed\n');
    }
  };
}

/** Unref'd so the monitor never holds the worker open during a graceful shutdown. */
export function startQueueMonitor(): void {
  const tick = createQueueMonitor();
  void tick();
  setInterval(() => void tick(), MONITOR_INTERVAL_MS).unref();
}
