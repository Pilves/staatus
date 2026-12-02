import type { GridShift } from './grid';
import type { StaffingWindow } from './new-shift-hours';
/** A position remains individually addressable; the chooser displays equivalent slots once. */
export function openingChoices(shifts: GridShift[]) {
  const groups = new Map<string, GridShift[]>();
  for (const shift of shifts) {
    const key = `${shift.roleId}:${shift.startsAt}:${shift.endsAt}`;
    const group = groups.get(key) ?? [];
    group.push(shift); groups.set(key, group);
  }
  return [...groups.values()].map(group => ({ shift: [...group].sort((a,b) => a.id.localeCompare(b.id))[0], count: group.length }))
    .sort((a,b) => a.shift.startsAt-b.shift.startsAt || a.shift.endsAt-b.shift.endsAt || a.shift.roleName.localeCompare(b.shift.roleName));
}

/**
 * How many of the open positions at one role and time on a day were added
 * beyond the day's staffing need there. Only these are edited or
 * removed for one day: the need comes back from the staffing targets (§3.1).
 * `positions` counts every position at that time, assigned ones included.
 */
export const addedOpenings = (open: number, positions: number, needed: number) =>
  Math.min(open, Math.max(0, positions - needed));

/** The day's staffing need at a shift's role and local hours, as `staffingSlots` counts it: none on a past date. */
export function staffingNeed(windows: (StaffingWindow & { headcount: number })[], today: string, shift: Pick<GridShift, 'date' | 'roleId' | 'startTime' | 'endTime' | 'endsNextDay'>, needs?: { date: string; roleId: string; startTime: string; endTime: string; headcount: number }[]) {
  if (shift.date < today || shift.endsNextDay) return 0;
  if (needs) return needs.find(n => n.date === shift.date && n.roleId === shift.roleId && n.startTime === shift.startTime && n.endTime === shift.endTime)?.headcount ?? 0;
  const weekday = new Date(`${shift.date}T00:00:00Z`).getUTCDay() || 7;
  return windows.filter(w => w.roleId === shift.roleId && w.weekday === weekday && w.startTime === shift.startTime && w.endTime === shift.endTime
    && (w.effectiveFrom ?? shift.date) <= shift.date && shift.date <= (w.effectiveTo ?? shift.date))
    .reduce((total, w) => total + w.headcount, 0);
}
