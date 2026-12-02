import type { PeriodSyncState } from './calendar/sync-state';

/** How long the workspace waits on a publish before it sends the owner to Settings. */
export const SYNC_WATCH_MS = 60_000;
const FAST_POLL_MS = 3_000, FAST_PHASE_MS = 30_000, SLOW_POLL_MS = 10_000;

export type SyncNoticeStatus = 'pending' | 'synced' | 'failed' | 'slow';

/**
 * One sentence for the venue from its published periods' sync markers
 * (§3.5): a failure anywhere outranks a run still going, and a run still
 * going past the watch window is `slow`. `null` periods mean no Google
 * connection, so nothing is said.
 */
export function syncNoticeStatus(periods: PeriodSyncState[] | null, elapsedMs: number): SyncNoticeStatus | null {
  if (periods === null) return null;
  if (periods.some((p) => p.status === 'failed')) return 'failed';
  if (periods.some((p) => p.status === 'pending')) return elapsedMs >= SYNC_WATCH_MS ? 'slow' : 'pending';
  return 'synced';
}

/** Every 3 s while a sync usually finishes, then every 10 s; `null` ends the watch. */
export function nextPollDelay(elapsedMs: number): number | null {
  if (elapsedMs >= SYNC_WATCH_MS) return null;
  return elapsedMs < FAST_PHASE_MS ? FAST_POLL_MS : SLOW_POLL_MS;
}

export function failedPeriodIds(periods?: PeriodSyncState[] | null): string[] {
  return (periods ?? []).filter((p) => p.status === 'failed').map((p) => p.periodId);
}
