import type { CoverageShift, CoverageShortfall } from '../../server/coverage-calendar';

export type DayOpening = {
  key: string;
  /** The key without the period: publishing a next version keeps the slot. */
  slot: string;
  periodId: string;
  status: 'draft' | 'published';
  roleName: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  filled: number;
  missing: number;
  targetMissing: number;
  /** Open because the holder was erased before the shift started (ADR 0027). */
  reassign: number;
  /**
   * Open shifts with a published shift behind them first, so Find someone
   * (`openShiftIds[0]`) and Ask to cover act on the same shift.
   */
  openShiftIds: string[];
  /** `openShiftIds[0]` when a published shift stands behind it, which Ask to cover names; else null. */
  coverShiftId: string | null;
};

/** Group equal windows, preserving period boundaries and every target-only gap. */
export function dayOpenings(shifts: CoverageShift[], shortfalls: CoverageShortfall[]): DayOpening[] {
  const groups = new Map<string, DayOpening>();
  function group(row: CoverageShift | CoverageShortfall) {
    const endsNextDay = 'endsNextDay' in row ? row.endsNextDay : row.endTime <= row.startTime;
    const slot = JSON.stringify([row.roleName, row.startTime, row.endTime, endsNextDay]);
    const key = JSON.stringify([row.periodId, slot]);
    let item = groups.get(key);
    if (!item) {
      item = { key, slot, periodId: row.periodId, status: row.status, roleName: row.roleName,
        startTime: row.startTime, endTime: row.endTime, endsNextDay,
        filled: 0, missing: 0, targetMissing: 0, reassign: 0, openShiftIds: [], coverShiftId: null };
      groups.set(key, item);
    }
    return item;
  }
  // Stable: copied shifts lead each group, otherwise in the read's order.
  const ordered = [...shifts].sort((a, b) => Number(!!a.noPublishedSource) - Number(!!b.noPublishedSource));
  for (const shift of ordered) {
    const item = group(shift);
    if (shift.employeeName !== null) item.filled++;
    else {
      item.missing++; item.openShiftIds.push(shift.id); if (shift.needsReassigning) item.reassign++;
      if (!shift.noPublishedSource) item.coverShiftId ??= shift.id;
    }
  }
  for (const short of shortfalls) {
    const item = group(short);
    item.missing += short.missing;
    item.targetMissing += short.missing;
  }
  return [...groups.values()].filter((item) => item.missing > 0)
    .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.roleName.localeCompare(b.roleName) || a.key.localeCompare(b.key));
}

/** Group the visible openings by role while counting every shift in that role. */
export function dayRoleOpenings(shifts: CoverageShift[], shortfalls: CoverageShortfall[]) {
  const roles = new Map<string, { roleName: string; filled: number; needed: number; windows: DayOpening[] }>();
  for (const window of dayOpenings(shifts, shortfalls)) {
    let role = roles.get(window.roleName);
    if (!role) {
      const matchingShifts = shifts.filter((shift) => shift.roleName === window.roleName);
      role = {
        roleName: window.roleName,
        filled: matchingShifts.filter((shift) => shift.employeeName !== null).length,
        needed: matchingShifts.length + shortfalls.filter((short) => short.roleName === window.roleName).reduce((sum, short) => sum + short.missing, 0),
        windows: [],
      };
      roles.set(window.roleName, role);
    }
    role.windows.push(window);
  }
  return [...roles.values()];
}

/** The shift just filled; the next open shift of the same slot continues from it. */
export type FilledOpening = { periodId: string; slot: string; shiftId: string };

/**
 * Whether a Find someone leaf should load candidates by itself after a refresh:
 * it shows the slot just filled, with a different open shift. A published gap
 * is filled in a new draft version, so the row it comes back in is a new one.
 */
export function continuesFilling(filled: FilledOpening | null, row: FilledOpening) {
  return !!filled && filled.periodId === row.periodId && filled.slot === row.slot && filled.shiftId !== row.shiftId;
}
