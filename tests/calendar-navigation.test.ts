import { describe, expect, it } from 'vitest';
import { compactWeekDate, isoWeek, monthWeeks } from '../modules/scheduling/server/calendar-navigation';

describe('calendar navigation', () => {
  it('uses compact date-context months for English and Estonian server rendering', () => {
    expect(compactWeekDate('2026-10-08', 'en')).toBe('8 Oct');
    expect(compactWeekDate('2026-10-08', 'et')).toBe('8 okt');
  });
  it('numbers ISO weeks across both year boundaries', () => {
    expect(isoWeek('2021-01-01')).toBe(53);
    expect(isoWeek('2021-01-04')).toBe(1);
    expect(isoWeek('2024-12-30')).toBe(1);
  });
  it('includes complete Monday weeks around leap February and six-row months', () => {
    const weeks = monthWeeks('2024-02');
    expect(weeks[0][0]).toBe('2024-01-29');
    expect(weeks.at(-1)?.at(-1)).toBe('2024-03-03');
    expect(weeks.flat()).toContain('2024-02-29');
    expect(monthWeeks('2026-03')).toHaveLength(6);
    expect(new Set(weeks.flat()).size).toBe(weeks.length * 7);
  });
});
