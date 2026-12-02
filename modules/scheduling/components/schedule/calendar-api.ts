import type { prepareCalendarDay } from '../../server/calendar-edit';
import type { GridShift } from '../../server/grid';

export type Prepared = Extract<
  Awaited<ReturnType<typeof prepareCalendarDay>>,
  { grid: unknown }
>;
/** What the shift panel reads: a server answer, or the calendar's own read of the period until a fresh one arrives. */
export type PanelRead = Pick<Prepared, 'period' | 'shiftId'> & {
  grid: Pick<Prepared['grid'], 'timeZone' | 'minDailyRestHours'> & { weeks: { days: { shifts: GridShift[] }[] }[] };
};
export type Selection = { date: string; roleId: string; personId?: string };
export const hoursOf = (s: GridShift) => `${s.startTime}–${s.endTime}${s.endsNextDay ? ' +1' : ''}`;

export async function api(path: string, body?: unknown, method?: 'DELETE' | 'PATCH') {
  const response = await fetch(
    path,
    method && body === undefined
      ? { method }
      : body === undefined
      ? { cache: 'no-store' }
      : {
          method: method ?? 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'error');
  return result;
}

export const shiftUrl = (target: { periodId: string; shiftId: string }) =>
  `/api/owner/periods/${encodeURIComponent(target.periodId)}/shifts/${encodeURIComponent(target.shiftId)}`;
