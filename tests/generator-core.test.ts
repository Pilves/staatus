import { describe, expect, it } from 'vitest';
import { runGenerator } from '@/modules/scheduling/server/generator/core';
import type { EmployeeRow, ShiftRow, Snapshot } from '@/modules/scheduling/server/generator/types';
import { fallbackTarget } from '@/modules/scheduling/rules/hours-wish';
import { JURISDICTION_RULES } from '@/modules/scheduling/rules/jurisdiction';
import { fromLocal } from '@/modules/scheduling/rules/zoned';

/**
 * Pure greedy core (the project documentation §3.4 steps 1–8). Every
 * filter has a case that flips the outcome, so removing the filter fails a test
 * rather than quietly producing an illegal schedule.
 */
const TZ = 'Europe/Tallinn';
const at = (date: string, hour: number, minute = 0): Date => fromLocal(date, hour * 60 + minute, TZ);

const employee = (id: string, over: Partial<EmployeeRow> = {}): EmployeeRow => ({
  id,
  isMinor: false,
  compulsoryEducation: false,
  dateOfBirth: null,
  maxWeeklyHours: null,
  minWeeklyHours: null,
  desiredWeeklyHours: null,
  summedWorkingTime: false,
  locationIds: ['loc-a'],
  roleIds: ['barista'],
  templates: [],
  exceptions: [],
  schedulingPreference: 'balanced',
  ...over,
});

const shift = (id: string, date: string, from: number, to: number, over: Partial<ShiftRow> = {}): ShiftRow => ({
  id,
  locationId: 'loc-a',
  roleId: 'barista',
  start: at(date, from),
  end: at(date, to),
  isManualOverride: false,
  assignedEmployeeId: null,
  ...over,
});

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  rules: JURISDICTION_RULES.ET,
  timeZone: TZ,
  accountingPeriodWeeks: 4,
  hoursBasis: 'week',
  monthWeeks: 4,
  accountingWindow: { start: at('2026-06-01', 0), end: at('2026-06-29', 0) },
  shifts: [],
  employees: [],
  worked: [],
  history: [],
  ...over,
});

describe('generator core', () => {
  it('assigns an eligible employee and reports nothing unfilled', () => {
    const result = runGenerator(
      snapshot({ shifts: [shift('s1', '2026-06-01', 8, 16)], employees: [employee('e1')] }),
    );
    expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    expect(result.unfilled).toEqual([]);
  });

  it('spreads work by fewest hours assigned so far (§3.4 step 7)', () => {
    const result = runGenerator(
      snapshot({
        shifts: [shift('s1', '2026-06-01', 8, 16), shift('s2', '2026-06-04', 8, 16)],
        employees: [employee('e1'), employee('e2')],
      }),
    );
    expect(result.assignments).toEqual([
      { shiftId: 's1', employeeId: 'e1' },
      { shiftId: 's2', employeeId: 'e2' },
    ]);
  });

  it('breaks an hours tie by soft availability, then by employee id', () => {
    const soft = employee('e2', {
      templates: [{ weekday: 1, startMinutes: 8 * 60, endMinutes: 16 * 60, kind: 'soft' }],
    });
    const result = runGenerator(
      snapshot({ shifts: [shift('s1', '2026-06-01', 8, 16)], employees: [employee('e1'), soft] }),
    );
    expect(result.assignments[0].employeeId).toBe('e2');

    const tied = runGenerator(
      snapshot({ shifts: [shift('s1', '2026-06-01', 8, 16)], employees: [employee('e2'), employee('e1')] }),
    );
    expect(tied.assignments[0].employeeId).toBe('e1');
  });

  it('never reassigns a manual override but still counts its hours', () => {
    const override = shift('s1', '2026-06-01', 8, 16, {
      isManualOverride: true,
      assignedEmployeeId: 'e1',
    });
    const result = runGenerator(
      snapshot({
        shifts: [override, shift('s2', '2026-06-01', 20, 23)],
        employees: [employee('e1')],
        worked: [{ employeeId: 'e1', shiftId: 's1', start: override.start, end: override.end }],
      }),
    );
    // s1 is absent from the output: it keeps the assignment it already has.
    expect(result.assignments).toEqual([]);
    // …and its hours still block e1 from the same evening (11h rest).
    expect(result.unfilled).toEqual([
      {
        shiftId: 's2',
        isManualOverride: false,
        reasons: expect.objectContaining({ dailyRest: 1 }),
      },
    ]);
  });

  it('reports a manual override nobody was ever put on (§3.1 step 3)', () => {
    // The manager created the shift and left it open. No filter rejected
    // anybody, so it belongs in `unfilled` with an empty reason set rather than
    // in neither list, where review would never show it.
    const open = shift('s1', '2026-06-01', 8, 16, {
      isManualOverride: true,
      assignedEmployeeId: null,
    });
    const result = runGenerator(snapshot({ shifts: [open], employees: [employee('e1')] }));
    expect(result.assignments).toEqual([]);
    expect(result.unfilled).toEqual([
      {
        shiftId: 's1',
        isManualOverride: true,
        reasons: { eligibility: 0, availability: 0, minor: 0, dailyRest: 0, weeklyRest: 0, nightWork: 0, maxHours: 0 },
      },
    ]);
  });

  it('seeds fairness from the accounting window, not the widened load window', () => {
    // `worked` is read seven days either side of the accounting window for the
    // rest checks. e1's only shift sits in that margin, so it must not count
    // towards the fairness order — otherwise e2 wins a shift e1 should get on
    // a tie, purely because of a shift outside the period being balanced.
    const outsideWindow = {
      employeeId: 'e1',
      shiftId: 'p0',
      start: at('2026-05-26', 8),
      end: at('2026-05-26', 16),
    };
    const result = runGenerator(
      snapshot({
        shifts: [shift('s1', '2026-06-10', 8, 16)],
        employees: [employee('e1'), employee('e2')],
        worked: [outsideWindow],
      }),
    );
    expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
  });

  it('reports an unfilled shift with a count per filter (§3.1 step 3)', () => {
    const wrongRole = employee('e1', { roleIds: ['roaster'] });
    const unavailable = employee('e2', {
      templates: [{ weekday: 1, startMinutes: 8 * 60, endMinutes: 12 * 60, kind: 'hard' }],
    });
    const result = runGenerator(
      snapshot({ shifts: [shift('s1', '2026-06-01', 8, 16)], employees: [wrongRole, unavailable] }),
    );
    expect(result.assignments).toEqual([]);
    expect(result.unfilled).toEqual([
      {
        shiftId: 's1',
        isManualOverride: false,
        reasons: { eligibility: 1, availability: 1, minor: 0, dailyRest: 0, weeklyRest: 0, nightWork: 0, maxHours: 0 },
      },
    ]);
  });

  it('excludes a minor from a shift that runs past the night cutoff', () => {
    const minor = employee('e1', { isMinor: true });
    const result = runGenerator(
      snapshot({ shifts: [shift('s1', '2026-06-01', 16, 23)], employees: [minor] }),
    );
    expect(result.unfilled[0].reasons.minor).toBe(1);
  });

  it('applies the compulsory-education bracket the employee row carries', () => {
    // 2026-07-15 is a school holiday, so a 16-year-old out of compulsory
    // education may work the 18:00-21:00 shift and one still in it may not:
    // the night cutoff is 22:00 for the first and 20:00 for the second.
    const shifts = [shift('s1', '2026-07-15', 18, 21)];
    const born = { isMinor: true, dateOfBirth: '2010-01-01' };
    const outOfSchool = employee('e1', born);
    const atSchool = employee('e1', { ...born, compulsoryEducation: true });

    expect(runGenerator(snapshot({ shifts, employees: [outOfSchool] })).assignments).toEqual([
      { shiftId: 's1', employeeId: 'e1' },
    ]);
    const refused = runGenerator(snapshot({ shifts, employees: [atSchool] }));
    expect(refused.assignments).toEqual([]);
    expect(refused.unfilled[0].reasons.minor).toBe(1);
  });

  it('excludes an employee whose 48-hour weekly rest would be lost', () => {
    const worked = ['2026-05-27', '2026-05-28', '2026-05-29', '2026-05-30', '2026-05-31'].map(
      (d, i) => ({ employeeId: 'e1', shiftId: `p${i}`, start: at(d, 8), end: at(d, 12) }),
    );
    const result = runGenerator(
      snapshot({ shifts: [shift('s1', '2026-06-01', 8, 12)], employees: [employee('e1')], worked }),
    );
    expect(result.unfilled[0].reasons.weeklyRest).toBe(1);
  });

  describe('night workers (TLS § 50, filter 5a)', () => {
    // Four 10-hour nights (22:00–08:00) already worked: 40 h, a long enough
    // weekend before them that weekly rest holds, 14 h between each night.
    const nights = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04'];
    const worked = (from: number, to: number) =>
      nights.map((d, i) => ({ employeeId: 'e1', shiftId: `p${i}`, start: at(d, from), end: at(d, to) }));

    it('leaves a fifth night unfilled when it takes the night worker past 48 h in 7 days', () => {
      const result = runGenerator(
        snapshot({ shifts: [shift('s1', '2026-06-05', 22, 32)], employees: [employee('e1')], worked: worked(22, 32) }),
      );
      expect(result.assignments).toEqual([]);
      expect(result.unfilled).toEqual([
        {
          shiftId: 's1',
          isManualOverride: false,
          reasons: { eligibility: 0, availability: 0, minor: 0, dailyRest: 0, weeklyRest: 0, nightWork: 1, maxHours: 0 },
        },
      ]);
    });

    it('gives that night to a colleague with hours left', () => {
      const result = runGenerator(
        snapshot({ shifts: [shift('s1', '2026-06-05', 22, 32)], employees: [employee('e1'), employee('e2')], worked: worked(22, 32) }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e2' }]);
    });

    it('does not hold the same 50 h of day shifts to the cap', () => {
      const result = runGenerator(
        snapshot({ shifts: [shift('s1', '2026-06-05', 8, 18)], employees: [employee('e1')], worked: worked(8, 18) }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    });

    it('holds a shift to the cap from its third night hour, not before', () => {
      // 40 h of days, then a 10-hour shift to midnight (two night hours, 50 h)
      // passes; an hour longer is three night hours and 51 h, and does not.
      const days = worked(8, 18);
      const evening = runGenerator(
        snapshot({ shifts: [shift('s1', '2026-06-05', 14, 24)], employees: [employee('e1')], worked: days }),
      );
      expect(evening.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
      const late = runGenerator(
        snapshot({ shifts: [shift('s1', '2026-06-05', 14, 25)], employees: [employee('e1')], worked: days }),
      );
      expect(late.unfilled[0].reasons.nightWork).toBe(1);
    });

    it('a representative night crew: two weeks of 12-hour nights, three people, nobody past 48 h', () => {
      // 19:00–07:00 every night for 14 nights; 12 h each, 8 of them at night.
      const dates = Array.from({ length: 14 }, (_, i) => `2026-06-${String(i + 1).padStart(2, '0')}`);
      const shifts = dates.map((d, i) => shift(`n${i}`, d, 19, 31));
      const crew = ['e1', 'e2', 'e3'].map((id) => employee(id));
      const result = runGenerator(snapshot({ shifts, employees: crew }));

      expect(result.unfilled).toEqual([]);
      const byShift = new Map(shifts.map((s) => [s.id, s]));
      for (const { id: employeeId } of crew) {
        const mine = result.assignments.filter((a) => a.employeeId === employeeId).map((a) => byShift.get(a.shiftId)!);
        expect(mine.length).toBeGreaterThan(3);
        for (const night of mine) {
          const week = mine.filter((s) => s.end > new Date(night.end.getTime() - 7 * 24 * 3600 * 1000) && s.end <= night.end);
          expect(week.length * 12).toBeLessThanOrEqual(48);
        }
      }

      // One night porter for a week of 10-hour nights after a weekend off:
      // four nights reach 40 h; the fifth would be 50 h in 7 days. The sixth
      // fails weekly rest first, and the seventh is the cap again.
      const week = ['01', '02', '03', '04', '05', '06', '07'].map((d, i) => shift(`w${i}`, `2026-06-${d}`, 22, 32));
      const porter = runGenerator(snapshot({ shifts: week, employees: [employee('e1')] }));
      expect(porter.assignments.map((a) => a.shiftId)).toEqual(['w0', 'w1', 'w2', 'w3']);
      expect(porter.unfilled.map((u) => [u.shiftId, u.reasons.nightWork, u.reasons.weeklyRest])).toEqual([
        ['w4', 1, 0], ['w5', 0, 1], ['w6', 1, 0],
      ]);
    });
  });

  it('the same rest gap passes under the 36h summed-working-time exception (M9-WP11, TLS §52(2))', () => {
    // Same worked pattern as the test above: the candidate's rolling 7-day
    // window has a 44h rest gap — short of the standard 48h, long enough for
    // the 36h exception. None of `worked` falls inside the (default) 4-week
    // accounting window starting 2026-06-01, so the period-average condition
    // is trivially satisfied and only `summedWorkingTime` decides the outcome.
    const worked = ['2026-05-27', '2026-05-28', '2026-05-29', '2026-05-30', '2026-05-31'].map(
      (d, i) => ({ employeeId: 'e1', shiftId: `p${i}`, start: at(d, 8), end: at(d, 12) }),
    );
    const withFlag = runGenerator(
      snapshot({
        shifts: [shift('s1', '2026-06-01', 8, 12)],
        employees: [employee('e1', { summedWorkingTime: true })],
        worked,
      }),
    );
    expect(withFlag.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    expect(withFlag.unfilled).toEqual([]);

    // Same data, flag unset: back to the standard 48h and the shift goes
    // unfilled, exactly like the test above.
    const withoutFlag = runGenerator(
      snapshot({
        shifts: [shift('s1', '2026-06-01', 8, 12)],
        employees: [employee('e1', { summedWorkingTime: false })],
        worked,
      }),
    );
    expect(withoutFlag.assignments).toEqual([]);
    expect(withoutFlag.unfilled[0].reasons.weeklyRest).toBe(1);
  });

  it('excludes an employee whose hours from an earlier period reach the cap', () => {
    // 20h/week over 4 weeks = 80h. 76h are already published in this window.
    const worked = Array.from({ length: 19 }, (_, i) => ({
      employeeId: 'e1',
      shiftId: `p${i}`,
      start: at('2026-06-02', 0),
      end: at('2026-06-02', 4),
    }));
    const result = runGenerator(
      snapshot({
        shifts: [shift('s1', '2026-06-20', 8, 16)],
        employees: [employee('e1', { maxWeeklyHours: 20 })],
        worked,
      }),
    );
    expect(result.unfilled[0].reasons.maxHours).toBe(1);
  });

  // . The preference is a tiebreaker below hours fairness and above the
  // soft-availability score, and it is worth nothing at all against a hard
  // filter. Each case below flips only on that placement.
  describe('employee scheduling preference', () => {
    // 2026-06-01 is a Monday; the history rows are the same 08:00 Monday
    // pattern at the same location and role the shifts below ask for.
    const worked = (employeeId: string, times: number) =>
      Array.from({ length: times }, () => ({
        employeeId,
        weekday: 1,
        startMinutes: 8 * 60,
        locationId: 'loc-a',
        roleId: 'barista',
      }));

    it('prefers a `stable` employee for a pattern they already worked', () => {
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-01', 8, 16)],
          employees: [
            employee('e1'),
            employee('e2', { schedulingPreference: 'stable' }),
          ],
          history: worked('e2', 1),
        }),
      );
      // Without the preference the id tiebreaker would have picked e1.
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e2' }]);
    });

    it('pushes a `varied` employee away from a pattern they keep repeating', () => {
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-01', 8, 16)],
          employees: [
            employee('e1', { schedulingPreference: 'varied' }),
            employee('e2'),
          ],
          history: worked('e1', 1),
        }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e2' }]);
    });

    it('ignores history under the default `balanced` preference', () => {
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-01', 8, 16)],
          employees: [employee('e1'), employee('e2')],
          history: worked('e2', 5),
        }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    });

    it('scores a pattern nobody worked at zero, so ids still decide', () => {
      // A different weekday in history: the Monday shift matches nothing, so
      // the `stable` employee gets no pull and the id order stands.
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-01', 8, 16)],
          employees: [employee('e1'), employee('e2', { schedulingPreference: 'stable' })],
          history: worked('e2', 2).map((h) => ({ ...h, weekday: 4 })),
        }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    });

    it('never outranks hours fairness', () => {
      // e2 wants the pattern and already worked it, but e1 has eight fewer
      // hours in the accounting window. Fair hours is the promise to everyone,
      // so one person's taste must not cost another person theirs.
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-08', 8, 16)],
          employees: [employee('e1'), employee('e2', { schedulingPreference: 'stable' })],
          worked: [{ employeeId: 'e2', shiftId: 'p0', start: at('2026-06-01', 8), end: at('2026-06-01', 16) }],
          history: worked('e2', 3),
        }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    });

    it('never outranks a hard filter', () => {
      // e2 is `stable` with the matching history and is still refused: the
      // shift is outside their hard availability window.
      const unavailable = employee('e2', {
        schedulingPreference: 'stable',
        templates: [{ weekday: 1, startMinutes: 8 * 60, endMinutes: 12 * 60, kind: 'hard' }],
      });
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-01', 8, 16)],
          employees: [employee('e1'), unavailable],
          history: worked('e2', 3),
        }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    });

    it('outranks the soft-availability score', () => {
      // e1 has declared the shift soft-available and e2 has not, which on its
      // own would hand the shift to e1 (see the tie test above). e2's `stable`
      // history outranks it: the preference is the employee's own answer to
      // the question the sort is asking.
      const soft = employee('e1', {
        templates: [{ weekday: 1, startMinutes: 8 * 60, endMinutes: 16 * 60, kind: 'soft' }],
      });
      const result = runGenerator(
        snapshot({
          shifts: [shift('s1', '2026-06-01', 8, 16)],
          employees: [soft, employee('e2', { schedulingPreference: 'stable' })],
          history: worked('e2', 1),
        }),
      );
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e2' }]);
    });
  });

  it('is deterministic and ordered by shift start', () => {
    const shifts = [shift('s2', '2026-06-04', 8, 16), shift('s1', '2026-06-01', 8, 16)];
    const employees = [employee('e2'), employee('e1')];
    const a = runGenerator(snapshot({ shifts, employees }));
    const b = runGenerator(snapshot({ shifts: [...shifts].reverse(), employees: [...employees].reverse() }));
    expect(a.assignments).toEqual(b.assignments);
    expect(a.assignments.map((x) => x.shiftId)).toEqual(['s1', 's2']);
  });

  it('orders shifts that start together by end, location and role before id, so fresh ids cannot change the rota', () => {
    // One person who can take either role, two shifts at the same instant: whichever
    // comes first gets them. "Regenerate everything" gives both shifts new random ids.
    const both = [employee('e1', { roleIds: ['barista', 'roaster'] })];
    const run = (baristaId: string, roasterId: string) => runGenerator(snapshot({
      shifts: [
        shift(roasterId, '2026-06-01', 8, 16, { roleId: 'roaster' }),
        shift(baristaId, '2026-06-01', 8, 16),
      ],
      employees: both,
    })).assignments.map((a) => (a.shiftId === baristaId ? 'barista' : 'roaster'));
    expect(run('a', 'z')).toEqual(['barista']);
    expect(run('z', 'a')).toEqual(['barista']);
  });

  describe('weekly hours wish (ADR 0019)', () => {
    // Four 8-hour day shifts on consecutive days: rest never binds, so the
    // order is decided by step 7 alone.
    const week = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04']
      .map((date, i) => shift(`s${i + 1}`, date, 8, 16));
    const counts = (assignments: { employeeId: string }[]) =>
      assignments.reduce<Record<string, number>>(
        (acc, a) => ({ ...acc, [a.employeeId]: (acc[a.employeeId] ?? 0) + 1 }), {});

    it('offers more hours to whoever is furthest below their wish', () => {
      const result = runGenerator(snapshot({
        shifts: week,
        employees: [employee('e1', { desiredWeeklyHours: 10 }), employee('e2', { desiredWeeklyHours: 30 })],
      }));
      // s1 is a 0/0 tie broken by id; after that e1 sits at 8/10 and e2 climbs
      // 8/30 → 16/30 → 24/30 before reaching e1's ratio.
      expect(result.assignments.map((a) => a.employeeId)).toEqual(['e1', 'e2', 'e2', 'e2']);
    });

    it('is inert when nobody has a wish, whatever the caps', () => {
      // Different caps (none of them binding) and no wishes: every target is
      // the same fallback, so the order is fewest hours first, as before.
      const result = runGenerator(snapshot({
        shifts: [...week, shift('s5', '2026-06-05', 8, 16), shift('s6', '2026-06-06', 8, 16)],
        employees: [
          employee('e1'),
          employee('e2', { maxWeeklyHours: 20, minWeeklyHours: 5 }),
          employee('e3', { maxWeeklyHours: 40 }),
        ],
      }));
      expect(result.assignments.map((a) => a.employeeId)).toEqual(['e1', 'e2', 'e3', 'e1', 'e2', 'e3']);
    });

    it('holds a wish inside the owner\'s max', () => {
      // e1 asked for 40 but the owner caps them at 16, so e1 is measured
      // against 16: after one shift e1 is at 8/16 and e2 at 8/20 wins s3.
      // Measured against 40, e1 (8/40) would have taken s3.
      const result = runGenerator(snapshot({
        shifts: week.slice(0, 3),
        employees: [
          employee('e1', { desiredWeeklyHours: 40, maxWeeklyHours: 16 }),
          employee('e2', { desiredWeeklyHours: 20 }),
        ],
      }));
      expect(result.assignments.map((a) => a.employeeId)).toEqual(['e1', 'e2', 'e2']);
    });

    it('never lets a wish past a filter', () => {
      const away = employee('e1', {
        desiredWeeklyHours: 40,
        exceptions: [{ date: '2026-06-01', isAvailable: false, startMinutes: null, endMinutes: null, kind: 'hard' }],
      });
      const result = runGenerator(snapshot({
        shifts: [shift('s1', '2026-06-01', 8, 16)],
        employees: [away, employee('e2', { desiredWeeklyHours: 5 })],
      }));
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e2' }]);
    });

    it('sits above the scheduling preference', () => {
      // e2 would win on `stable` (one repeat of this exact pattern), but e1 is
      // further below a larger wish once both have one shift.
      const history = [{ employeeId: 'e2', weekday: 3, startMinutes: 8 * 60, locationId: 'loc-a', roleId: 'barista' }];
      const worked = [
        { employeeId: 'e1', shiftId: 'w1', start: at('2026-06-01', 8), end: at('2026-06-01', 16) },
        { employeeId: 'e2', shiftId: 'w2', start: at('2026-06-01', 8), end: at('2026-06-01', 16) },
      ];
      const result = runGenerator(snapshot({
        shifts: [shift('s1', '2026-06-03', 8, 16)],
        employees: [
          employee('e1', { desiredWeeklyHours: 40 }),
          employee('e2', { desiredWeeklyHours: 20, schedulingPreference: 'stable' }),
        ],
        worked,
        history,
      }));
      expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'e1' }]);
    });

    it('is deterministic whatever order the snapshot arrives in', () => {
      const employees = [
        employee('e1', { desiredWeeklyHours: 12 }),
        employee('e2'),
        employee('e3', { desiredWeeklyHours: 32, maxWeeklyHours: 40 }),
        employee('e4', { maxWeeklyHours: 24 }),
      ];
      const shifts = [...week, shift('s5', '2026-06-05', 8, 16), shift('s6', '2026-06-06', 8, 16),
        shift('s7', '2026-06-08', 8, 16), shift('s8', '2026-06-09', 8, 16)];
      const a = runGenerator(snapshot({ shifts, employees }));
      const b = runGenerator(snapshot({ shifts: [...shifts].reverse(), employees: [...employees].reverse() }));
      const c = runGenerator(snapshot({ shifts, employees }));
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      // e3 wished for most and gets most; e1 wished for least and gets least.
      const n = counts(a.assignments);
      expect(n.e3).toBeGreaterThan(n.e2);
      expect(n.e1).toBeLessThan(n.e2);
    });

    it('measures a non-wisher against the median of every wish-or-cap', () => {
      const row = (desiredWeeklyHours: number | null, maxWeeklyHours: number | null, minWeeklyHours: number | null = null) =>
        ({ desiredWeeklyHours, maxWeeklyHours, minWeeklyHours });
      expect(fallbackTarget([row(30, null), row(null, 40), row(null, 20), row(null, null)])).toBe(30);
      expect(fallbackTarget([row(null, 20), row(null, 40)])).toBe(30);
      // A wish counts as clamped; a zero cap is nobody's figure.
      expect(fallbackTarget([row(40, 16), row(null, 0)])).toBe(16);
      expect(fallbackTarget([row(null, null)])).toBe(1);
    });
  });
});

describe('working relationships', () => {
  it('still assigns a learner when no experienced support is available', () => {
    const result = runGenerator(snapshot({ shifts: [shift('s1', '2026-06-01', 8, 16)], employees: [employee('new')],
      pairRules: [{ employeeId: 'new', otherEmployeeId: 'mentor', kind: 'mentor' }],
    }));
    expect(result.assignments).toEqual([{ shiftId: 's1', employeeId: 'new' }]);
    expect(result.unfilled).toEqual([]);
  });
  it('chooses an experienced colleague for a learner already assigned to another role', () => {
    const result = runGenerator(snapshot({
      shifts: [shift('training', '2026-06-01', 8, 16, { roleId: 'a-new' }), shift('support', '2026-06-01', 8, 16, { roleId: 'z-barista' })],
      employees: [employee('new', { roleIds: ['a-new'] }), employee('a-other', { roleIds: ['z-barista'] }), employee('z-mentor', { roleIds: ['z-barista'] })],
      pairRules: [{ employeeId: 'new', otherEmployeeId: 'z-mentor', kind: 'mentor' }],
    }));
    expect(result.assignments).toContainEqual({ shiftId: 'support', employeeId: 'z-mentor' });
    expect(result.unfilled).toEqual([]);
  });
  it('prefers other colleagues on equal hours, but avoidance never prevents coverage', () => {
    const base = snapshot({ shifts: [shift('new', '2026-06-01', 8, 16)],
      employees: [employee('a'), employee('b'), employee('colleague', { roleIds: [] })],
      pairRules: [{ employeeId: 'colleague', otherEmployeeId: 'a', kind: 'avoid' }],
      worked: [{ employeeId: 'colleague', shiftId: 'existing', locationId: 'loc-a', start: at('2026-06-01', 8), end: at('2026-06-01', 16) }],
    });
    expect(runGenerator(base).assignments[0].employeeId).toBe('b');
    expect(runGenerator({ ...base, employees: base.employees.filter((e) => e.id !== 'b') }).assignments[0].employeeId).toBe('a');
  });
  it('keeps hours fairness above pair preferences and preserves manual assignments', () => {
    const result = runGenerator(snapshot({
      shifts: [shift('manual', '2026-06-01', 8, 16, { isManualOverride: true, assignedEmployeeId: 'colleague' }), shift('new', '2026-06-01', 8, 16)],
      employees: [employee('a'), employee('b'), employee('colleague')],
      pairRules: [{ employeeId: 'a', otherEmployeeId: 'colleague', kind: 'avoid' }],
      worked: [
        { employeeId: 'colleague', shiftId: 'manual', locationId: 'loc-a', start: at('2026-06-01', 8), end: at('2026-06-01', 16) },
        { employeeId: 'b', shiftId: 'later', locationId: 'loc-a', start: at('2026-06-05', 8), end: at('2026-06-05', 16) },
      ],
    }));
    expect(result.assignments).toEqual([{ shiftId: 'new', employeeId: 'a' }]);
  });
});
