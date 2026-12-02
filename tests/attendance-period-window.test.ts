import { describe, expect, it } from 'vitest';
import { accountingWindow, workedSoFar } from '../modules/attendance/server/period-window';
import type { DayRow, PeriodRow } from '../modules/attendance/server/types';

const main = { id: 'main', accountingPeriodWeeks: 4 };
const depot = { id: 'depot', accountingPeriodWeeks: 2 };

describe('attendance accounting window (§3.4)', () => {
  it('ends at the end of the schedule period around the day, a published version over a draft', () => {
    expect(accountingWindow('2026-09-25', [main], [
      { locationId: 'main', startDate: '2026-09-25', endDate: '2026-10-01', status: 'draft' },
      { locationId: 'main', startDate: '2026-09-25', endDate: '2026-10-02', status: 'published' },
      { locationId: 'main', startDate: '2026-09-25', endDate: '2026-10-09', status: 'superseded' },
    ])).toEqual({ from: '2026-09-05', to: '2026-10-02' });
  });

  it('ends on the day itself when no period covers it, and ignores other locations\' periods', () => {
    expect(accountingWindow('2026-09-25', [depot], [
      { locationId: 'main', startDate: '2026-09-20', endDate: '2026-10-20', status: 'published' },
    ])).toEqual({ from: '2026-09-12', to: '2026-09-25' });
  });

  it('spans the union for several locations, capped to what one report may cover', () => {
    expect(accountingWindow('2026-09-25', [main, depot], [
      { locationId: 'depot', startDate: '2026-09-21', endDate: '2026-10-04', status: 'published' },
    ])).toEqual({ from: '2026-08-29', to: '2026-10-04' });
    expect(accountingWindow('2026-09-25', [{ id: 'long', accountingPeriodWeeks: 26 }], []))
      .toEqual({ from: '2026-06-26', to: '2026-09-25' });
  });

  it('falls back to one month with nothing to go on', () => {
    expect(accountingWindow('2026-09-25', [], [])).toEqual({ from: '2026-08-26', to: '2026-09-25' });
  });
});

describe('attendance totals as of now', () => {
  const shift = (start: string, end: string) => ({
    shiftId: start, employeeId: 'e', employeeName: 'Jaan', locationId: 'main', locationName: 'Main',
    start: new Date(start), end: new Date(end),
  });
  const day = (shifts: ReturnType<typeof shift>[]): DayRow => ({
    date: '2026-09-25', employeeId: 'e', employeeName: 'Jaan', locationId: 'main', locationName: 'Main',
    shifts, entries: [], scheduledMinutes: 0, actualMinutes: 0, varianceMinutes: 0, status: 'absent', corrected: false,
  });
  const total = (days: DayRow[], actualMinutes: number): PeriodRow => ({
    employeeId: 'e', employeeName: 'Jaan', scheduledMinutes: 999, actualMinutes, varianceMinutes: 0, days,
  });

  it('counts rostered time only up to now, and drops people with nothing yet', () => {
    const now = new Date('2026-09-25T08:00:00Z');
    const past = shift('2026-09-24T04:00:00Z', '2026-09-24T12:00:00Z');
    const running = shift('2026-09-25T06:00:00Z', '2026-09-25T10:00:00Z');
    const later = shift('2026-09-26T04:00:00Z', '2026-09-26T12:00:00Z');

    expect(workedSoFar([total([day([past]), day([running, later])], 600)], now)).toEqual([
      expect.objectContaining({ scheduledMinutes: 600, actualMinutes: 600, varianceMinutes: 0 }),
    ]);
    // "0 min / 8 h" at 01:40 for a 07:00 start ( QA bug 18) is nothing at all yet.
    expect(workedSoFar([total([day([later])], 0)], now)).toEqual([]);
    // Unscheduled work still counts.
    expect(workedSoFar([total([day([])], 45)], now)).toEqual([
      expect.objectContaining({ scheduledMinutes: 0, actualMinutes: 45, varianceMinutes: 45 }),
    ]);
  });
});
