import type { StaffingTarget } from './staffing';

/** A location's staffing window as its staffing page saves it; it never runs past midnight. */
export type StaffingWindow = Pick<StaffingTarget, 'roleId' | 'weekday' | 'startTime' | 'endTime' | 'effectiveFrom' | 'effectiveTo'>;

/** Use effective per-day needs when the calendar has them; zero is not a working window. */
export function windowsForDate(windows: StaffingWindow[], date: string, needs?: { date: string; roleId: string; startTime: string; endTime: string; headcount: number }[]): StaffingWindow[] {
  if (!needs) return windows;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  return needs.filter(n => n.date === date && n.headcount > 0).map(n => ({ roleId: n.roleId, weekday,
    startTime: n.startTime, endTime: n.endTime, effectiveFrom: date, effectiveTo: date }));
}

/**
 * The hours a new shift opens with: the role's staffing window on
 * that weekday, else the location's earliest window that day, else 09:00–17:00.
 * A window counts on the dates `staffingSlots` gives it, seasonal ones included,
 * and of several the earliest start wins.
 */
export function newShiftHours(windows: StaffingWindow[], date: string, roleId: string) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  const day = windows
    .filter(w => w.weekday === weekday && (w.effectiveFrom ?? date) <= date && date <= (w.effectiveTo ?? date))
    .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime));
  const pick = day.find(w => w.roleId === roleId) ?? day[0];
  return pick ? { start: pick.startTime, end: pick.endTime } : { start: '09:00', end: '17:00' };
}

/** Preserve a manager's edits when changing the role of a new shift. */
export function roleShiftHours(windows: StaffingWindow[], date: string, roleId: string, hours: { start: string; end: string }, edited: boolean) {
  return edited ? hours : newShiftHours(windows, date, roleId);
}
