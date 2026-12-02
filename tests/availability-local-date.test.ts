import { describe, expect, it } from 'vitest';
import { isHardAvailable, softAvailabilityScore, type AvailabilityKind, type ExceptionRow, type TemplateRow } from '@/modules/scheduling/rules/availability';
import { fromLocal } from '@/modules/scheduling/rules/zoned';

describe('availability from the previous local date on a 25-hour day', () => {
  for (const [zone, previous, date] of [
    ['Europe/Tallinn', '2026-10-24', '2026-10-25'],
    ['America/New_York', '2026-10-31', '2026-11-01'],
  ]) {
    for (const kind of ['hard', 'soft'] satisfies AvailabilityKind[]) {
      it.each(['template', 'exception'] as const)('%s covers the late shift and stops at its exact end: ' + zone + ' ' + kind, source => {
        const overnight: TemplateRow = { weekday: 6, startMinutes: 23 * 60 + 45, endMinutes: 23 * 60 + 40, kind };
        // Keep a template when using an exception: no templates means unconstrained.
        const templates = source === 'template' ? [overnight] : [{ ...overnight, startMinutes: 8 * 60, endMinutes: 9 * 60 }];
        const exceptions: ExceptionRow[] = source === 'exception' ? [{ date: previous, isAvailable: true, startMinutes: overnight.startMinutes, endMinutes: overnight.endMinutes, kind }] : [];
        const covered = { start: fromLocal(date, 23 * 60 + 30, zone), end: fromLocal(date, 23 * 60 + 40, zone) };
        const beyond = { start: covered.end, end: fromLocal(date, 23 * 60 + 41, zone) };
        const check = kind === 'hard' ? isHardAvailable : softAvailabilityScore;
        expect(check(covered, templates, exceptions, zone)).toBe(kind === 'hard' ? true : 1);
        expect(check(beyond, templates, exceptions, zone)).toBe(kind === 'hard' ? false : 0);
      });
    }
  }
});
