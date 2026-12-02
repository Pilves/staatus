import { GRACE_MINUTES } from '@/modules/attendance/server/variance';
import type { DayRow } from '@/modules/attendance/server/types';

/**
 * Why a day row needs a manager's eye: computed from
 * the row as it stands, never stored. A row somebody has already corrected
 * is taken as seen — the correction and its reason are the manager's answer —
 * so "Save and next" empties the list rather than leaving it where it was.
 *
 * `over` waits for a quarter hour past the rota: five minutes either side is
 * the grace the status already allows, and a few minutes of overrun is not a
 * question anyone needs to answer.
 *
 * An open entry is a question once it outlives its rostered end, or, with no
 * shift to end it, `OPEN_LIMIT_HOURS` after its clock-in — a forgotten
 * clock-out on unscheduled work otherwise counts up unnoticed until the 16 h
 * auto-close.
 */
export type Attention =
  | { reason: 'noClockIn' }
  | { reason: 'stillOpen'; end: Date }
  | { reason: 'openLong'; minutes: number }
  | { reason: 'late'; minutes: number }
  | { reason: 'leftEarly'; minutes: number }
  | { reason: 'over'; minutes: number }
  | { reason: 'unscheduled' };

const OVER_MINUTES = 15;
const MINUTE_MS = 60_000;
const OPEN_LIMIT_HOURS = 12;

export function attention(row: DayRow, now: Date): Attention | null {
  if (row.corrected) return null;
  const counted = row.entries.filter((entry) => entry.status !== 'voided');
  const start = row.shifts[0]?.start;
  const end = row.shifts.at(-1)?.end;

  if (row.status === 'in_progress') {
    if (end) return now > end ? { reason: 'stillOpen', end } : null;
    // `statusFor` (variance.ts) only sets 'in_progress' when this same `counted`
    // filtered to 'open' is non-empty, so `since` is never Math.min of [].
    const since = Math.min(...counted.filter((entry) => entry.status === 'open').map((entry) => entry.clockedInAt.getTime()));
    const minutes = Math.floor((now.getTime() - since) / MINUTE_MS);
    return minutes >= OPEN_LIMIT_HOURS * 60 ? { reason: 'openLong', minutes } : null;
  }
  if (row.status === 'unscheduled') return { reason: 'unscheduled' };
  if (row.status === 'absent') {
    // A shift that has not started yet is not a missing clock-in.
    return start && now.getTime() > start.getTime() + GRACE_MINUTES * MINUTE_MS ? { reason: 'noClockIn' } : null;
  }
  if (row.status === 'late' && start) {
    const firstIn = Math.min(...counted.map((entry) => entry.clockedInAt.getTime()));
    return { reason: 'late', minutes: Math.round((firstIn - start.getTime()) / MINUTE_MS) };
  }
  if (row.status === 'early_leave' && end) {
    const lastOut = Math.max(...counted.map((entry) => (entry.clockedOutAt ?? entry.clockedInAt).getTime()));
    return { reason: 'leftEarly', minutes: Math.round((end.getTime() - lastOut) / MINUTE_MS) };
  }
  if (row.varianceMinutes > OVER_MINUTES) return { reason: 'over', minutes: row.varianceMinutes };
  return null;
}
