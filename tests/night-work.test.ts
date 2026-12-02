import { describe, expect, it } from 'vitest';
import { getJurisdictionRules } from '../modules/scheduling/rules/jurisdiction';
import { isNightWorkerShift, nightHours, nightWorkCheck } from '../modules/scheduling/rules/night-work';
import { fromLocal } from '../modules/scheduling/rules/zoned';

// Töölepingu seadus § 50 : who is a night worker on a given day, and
// the 48 hours in seven days they may not exceed.

const rules = getJurisdictionRules('ET');
const tz = 'Europe/Tallinn';
const night = rules.nightWork;
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return fromLocal(date, h * 60 + m, tz);
};
const shift = (date: string, from: string, toDate: string, to: string) => ({ start: at(date, from), end: at(toDate, to) });

describe('night hours', () => {
  it('counts only the part between 22:00 and 06:00, across midnight and across a clock change', () => {
    expect(nightHours(shift('2026-10-05', '12:00', '2026-10-05', '20:00'), night, tz)).toBe(0);
    expect(nightHours(shift('2026-10-05', '20:00', '2026-10-06', '02:00'), night, tz)).toBe(4);
    expect(nightHours(shift('2026-10-05', '22:00', '2026-10-06', '08:00'), night, tz)).toBe(8);
    expect(nightHours(shift('2026-10-06', '03:00', '2026-10-06', '11:00'), night, tz)).toBe(3);
    // Clocks go back at 04:00 on 25 October 2026: the night is nine real hours.
    expect(nightHours(shift('2026-10-24', '22:00', '2026-10-25', '06:00'), night, tz)).toBe(9);
  });

  it('makes a night worker of a shift with three night hours, not of one with less', () => {
    expect(isNightWorkerShift(shift('2026-10-05', '19:00', '2026-10-06', '01:00'), night, tz)).toBe(true);
    expect(isNightWorkerShift(shift('2026-10-05', '16:00', '2026-10-06', '00:30'), night, tz)).toBe(false);
  });
});

describe('night worker seven-day cap (§ 50)', () => {
  const nights = (dates: string[], from = '22:00', to = '08:00') =>
    dates.map((d) => shift(d, from, new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), to));

  it('allows 48 hours in seven days and refuses the hour beyond it', () => {
    const [candidate, ...existing] = nights(['2026-10-09', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08']).reverse();
    // Five ten-hour nights: 50 h in the window ending Saturday 08:00.
    const refused = nightWorkCheck(nights(['2026-10-09'])[0], nights(['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08']), night, tz);
    expect(refused).toMatchObject({ ok: false, hours: 50, capHours: 48, nightHours: 8, windowFrom: at('2026-10-03', '08:00'), windowTo: at('2026-10-10', '08:00') });
    // Shorten one night to eight hours: 48, allowed.
    const allowed = nightWorkCheck(nights(['2026-10-09'])[0], [...nights(['2026-10-05', '2026-10-06', '2026-10-07']), shift('2026-10-08', '22:00', '2026-10-09', '06:00')], night, tz);
    expect(allowed).toEqual({ ok: true });
    expect(candidate).toBeDefined();
    expect(existing).toHaveLength(4);
  });

  it('holds only a night worker to the cap: the same 50 hours by day pass this rule', () => {
    const days = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'].map((d) => shift(d, '08:00', d, '18:00'));
    expect(nightWorkCheck(days[4], days.slice(0, 4), night, tz)).toEqual({ ok: true });
  });

  it('is rolling: hours from before a calendar week boundary count', () => {
    // Thu–Mon nights across a weekend: 50 h in the seven days ending Tuesday 08:00.
    const run = nights(['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']);
    expect(nightWorkCheck(run[4], run.slice(0, 4), night, tz)).toMatchObject({ ok: false, hours: 50 });
  });
});
