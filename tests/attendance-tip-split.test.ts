import { describe, expect, it } from 'vitest';
import {
  largestRemainder,
  parseKitchenBasisPoints,
  parseTotalCents,
  rangeProblem,
  splitTips,
  tipWindow,
  workedMinutes,
  type TipPerson,
} from '../modules/attendance/server/tip-split';

/**
 * The tip pool arithmetic (attendance spec §3b.7, ): strict parsing,
 * the business-zone window, minutes as the union of clipped intervals, and the
 * integer split whose cents always add up to the total.
 */

const sum = (shares: { amountCents: number }[]) => shares.reduce((total, share) => total + share.amountCents, 0);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('parseTotalCents', () => {
  it('accepts a comma or a dot with up to two decimals', () => {
    expect(parseTotalCents('250')).toBe(25_000);
    expect(parseTotalCents('250,5')).toBe(25_050);
    expect(parseTotalCents('250.55')).toBe(25_055);
    expect(parseTotalCents(' 12,05 ')).toBe(1205);
    expect(parseTotalCents('0,01')).toBe(1);
    expect(parseTotalCents('100000')).toBe(10_000_000);
    expect(parseTotalCents('100000,00')).toBe(10_000_000);
  });

  it('refuses zero, too much, and anything that is not one plain decimal', () => {
    for (const text of ['0', '0,00', '100000,01', '100001', '', ' ', '-5', '+5', '1e3', '1,234,5', '1.234,5',
      '1 000', '12,345', '12,', ',5', 'NaN', 'Infinity', '12€', '0x10']) {
      expect(parseTotalCents(text), text).toBeNull();
    }
  });
});

describe('parseKitchenBasisPoints', () => {
  it('reads percent to basis points, comma or dot', () => {
    expect(parseKitchenBasisPoints('20')).toBe(2000);
    expect(parseKitchenBasisPoints('0')).toBe(0);
    expect(parseKitchenBasisPoints('100')).toBe(10_000);
    expect(parseKitchenBasisPoints('12,5')).toBe(1250);
    expect(parseKitchenBasisPoints('33.33')).toBe(3333);
    expect(parseKitchenBasisPoints('100,00')).toBe(10_000);
  });

  it('refuses above 100, negatives, three decimals and junk', () => {
    for (const text of ['100,01', '101', '-1', '12,345', '', 'abc', '20%', '1e1']) {
      expect(parseKitchenBasisPoints(text), text).toBeNull();
    }
  });
});

describe('rangeProblem', () => {
  it('accepts a single day and 62 days ending today', () => {
    expect(rangeProblem('2026-10-19', '2026-10-19', '2026-10-19')).toBeNull();
    expect(rangeProblem('2026-08-19', '2026-10-19', '2026-10-19')).toBeNull();
  });

  it('refuses a reversed range, a future end and more than 62 days', () => {
    expect(rangeProblem('2026-10-19', '2026-10-18', '2026-10-19')).toBe('range_reversed');
    expect(rangeProblem('2026-10-19', '2026-10-20', '2026-10-19')).toBe('range_future');
    expect(rangeProblem('2026-08-18', '2026-10-19', '2026-10-19')).toBe('range_too_long');
  });
});

describe('tipWindow', () => {
  it('runs from local midnight of the first day to local midnight after the last', () => {
    const window = tipWindow('2026-03-02', '2026-03-03', 'Europe/Tallinn');
    expect(window.start.toISOString()).toBe('2026-03-01T22:00:00.000Z');
    expect(window.end.toISOString()).toBe('2026-03-03T22:00:00.000Z');
  });

  it('is 23 hours long on the spring DST day and 25 on the autumn one', () => {
    const spring = tipWindow('2026-03-29', '2026-03-29', 'Europe/Tallinn');
    expect(spring.end.getTime() - spring.start.getTime()).toBe(23 * 3_600_000);
    const autumn = tipWindow('2026-10-25', '2026-10-25', 'Europe/Tallinn');
    expect(autumn.end.getTime() - autumn.start.getTime()).toBe(25 * 3_600_000);
  });
});

describe('workedMinutes', () => {
  const window = tipWindow('2026-03-02', '2026-03-02', 'Europe/Tallinn');
  const at = (iso: string) => new Date(iso);

  it('clips an overnight entry to the window on both edges', () => {
    // 20:00 local on the 1st to 02:00 local on the 2nd: two hours fall inside.
    const minutes = workedMinutes([
      { employeeId: 'a', start: at('2026-03-01T18:00:00Z'), end: at('2026-03-02T00:00:00Z') },
      // 22:00 local on the 2nd to 04:00 local on the 3rd: two hours inside.
      { employeeId: 'b', start: at('2026-03-02T20:00:00Z'), end: at('2026-03-03T02:00:00Z') },
    ], window);
    expect(minutes.get('a')).toBe(120);
    expect(minutes.get('b')).toBe(120);
  });

  it('counts overlapping entries of one person once, as their union', () => {
    const minutes = workedMinutes([
      { employeeId: 'a', start: at('2026-03-02T06:00:00Z'), end: at('2026-03-02T10:00:00Z') },
      { employeeId: 'a', start: at('2026-03-02T08:00:00Z'), end: at('2026-03-02T12:00:00Z') },
      // Fully inside the first two.
      { employeeId: 'a', start: at('2026-03-02T07:00:00Z'), end: at('2026-03-02T07:30:00Z') },
      // Touching, not overlapping: still one run.
      { employeeId: 'a', start: at('2026-03-02T12:00:00Z'), end: at('2026-03-02T13:00:00Z') },
      // A separate stretch after a gap.
      { employeeId: 'a', start: at('2026-03-02T14:00:00Z'), end: at('2026-03-02T15:00:00Z') },
    ], window);
    expect(minutes.get('a')).toBe(8 * 60);
  });

  it('keeps people apart and rounds once from the summed time', () => {
    const minutes = workedMinutes([
      // 29.5 + 29.5 seconds: rounded per entry would be 0 + 0, rounded once it is 1 minute.
      { employeeId: 'a', start: at('2026-03-02T06:00:00Z'), end: at('2026-03-02T06:00:29.500Z') },
      { employeeId: 'a', start: at('2026-03-02T07:00:00Z'), end: at('2026-03-02T07:00:29.500Z') },
      { employeeId: 'b', start: at('2026-03-02T06:00:00Z'), end: at('2026-03-02T07:00:00Z') },
    ], window);
    expect(minutes.get('a')).toBe(1);
    expect(minutes.get('b')).toBe(60);
  });

  it('leaves out anyone with nothing inside the window', () => {
    const minutes = workedMinutes([
      { employeeId: 'a', start: at('2026-03-01T06:00:00Z'), end: at('2026-03-01T10:00:00Z') },
      { employeeId: 'b', start: at('2026-03-02T06:00:00Z'), end: at('2026-03-02T06:00:10Z') },
    ], window);
    expect([...minutes.keys()]).toEqual([]);
  });
});

describe('largestRemainder', () => {
  it('splits by minutes and always sums to the cents', () => {
    const shares = largestRemainder(1000, [
      { employeeId: 'a', minutes: 1 }, { employeeId: 'b', minutes: 1 }, { employeeId: 'c', minutes: 1 },
    ]);
    expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(1000);
    // 333.33 each; the one leftover cent goes by id when remainders and minutes tie.
    expect(Object.fromEntries(shares)).toEqual({ a: 334, b: 333, c: 333 });
  });

  it('gives the leftover to the larger remainder first', () => {
    // Exact 3.33 / 6.67: floors 3 and 6, the cent goes to b's larger remainder.
    const shares = largestRemainder(10, [{ employeeId: 'a', minutes: 1 }, { employeeId: 'b', minutes: 2 }]);
    expect(Object.fromEntries(shares)).toEqual({ a: 3, b: 7 });
  });

  it('breaks an equal remainder by more minutes', () => {
    // Exact 1.5 / 0.5 / 1.0: a and b both carry half a cent; a worked more and gets it.
    const shares = largestRemainder(3, [{ employeeId: 'a', minutes: 3 }, { employeeId: 'b', minutes: 1 }, { employeeId: 'c', minutes: 2 }]);
    expect(Object.fromEntries(shares)).toEqual({ a: 2, b: 0, c: 1 });
  });

  it('breaks an equal remainder and equal minutes by the lower employee id', () => {
    // Exact 0.4 / 0.4 / 0.2: z and m tie on remainder and minutes; m sorts first.
    const shares = largestRemainder(1, [
      { employeeId: 'z', minutes: 2 }, { employeeId: 'm', minutes: 2 }, { employeeId: 'a', minutes: 1 },
    ]);
    expect(Object.fromEntries(shares)).toEqual({ z: 0, m: 1, a: 0 });
  });

  it('gives everyone zero when there are no minutes', () => {
    expect(Object.fromEntries(largestRemainder(0, [{ employeeId: 'a', minutes: 0 }]))).toEqual({ a: 0 });
  });

  it('is exact for many people and large totals', () => {
    const people = Array.from({ length: 250 }, (_, n) => ({ employeeId: id(n), minutes: 1 + ((n * 7919) % 4000) }));
    for (const cents of [1, 99, 12_345, 10_000_000]) {
      const shares = largestRemainder(cents, people);
      expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(cents);
      const total = people.reduce((s, p) => s + p.minutes, 0);
      for (const person of people) {
        // Nobody is more than one cent off their exact share.
        expect(Math.abs(shares.get(person.employeeId)! - (cents * person.minutes) / total)).toBeLessThan(1);
      }
    }
  });

  it('answers the same whatever order people arrive in', () => {
    const people = [{ employeeId: 'c', minutes: 5 }, { employeeId: 'a', minutes: 5 }, { employeeId: 'b', minutes: 5 }];
    const forward = Object.fromEntries(largestRemainder(100, people));
    const backward = Object.fromEntries(largestRemainder(100, [...people].reverse()));
    expect(forward).toEqual(backward);
    expect(forward).toEqual({ a: 34, b: 33, c: 33 });
  });
});

describe('splitTips', () => {
  const people: TipPerson[] = [
    { employeeId: 'k1', group: 'kitchen', minutes: 480 },
    { employeeId: 'k2', group: 'kitchen', minutes: 240 },
    { employeeId: 's1', group: 'staff', minutes: 480 },
    { employeeId: 's2', group: 'staff', minutes: 480 },
    { employeeId: 's3', group: 'staff', minutes: 120 },
  ];

  it('gives the kitchen its basis points of the total and staff the rest', () => {
    const split = splitTips(25_000, 2000, people);
    if (!split.ok) throw new Error('refused');
    expect(split.kitchenCents).toBe(5000);
    expect(split.staffCents).toBe(20_000);
    expect(Object.fromEntries(split.shares.map((s) => [s.employeeId, s.amountCents]))).toEqual({
      // Staff: 20 000 over 480/480/120 of 1080 minutes = 8888.89 / 8888.89 / 2222.22.
      k1: 3333, k2: 1667, s1: 8889, s2: 8889, s3: 2222,
    });
    expect(sum(split.shares)).toBe(25_000);
  });

  it('rounds the kitchen share half up', () => {
    // 1 cent × 50 % = 0.5 → 1 to the kitchen.
    const half = splitTips(1, 5000, people);
    if (!half.ok) throw new Error('refused');
    expect([half.kitchenCents, half.staffCents]).toEqual([1, 0]);
    // 3 cents × 12.5 % = 0.375 → 0.
    const below = splitTips(3, 1250, people);
    if (!below.ok) throw new Error('refused');
    expect([below.kitchenCents, below.staffCents]).toEqual([0, 3]);
    // 101 cents × 33.33 % = 33.6633 → 34.
    const above = splitTips(101, 3333, people);
    if (!above.ok) throw new Error('refused');
    expect([above.kitchenCents, above.staffCents]).toEqual([34, 67]);
  });

  it('at 0 % lists the kitchen at zero and gives staff everything', () => {
    const split = splitTips(1000, 0, people);
    if (!split.ok) throw new Error('refused');
    expect(split.shares.filter((s) => s.group === 'kitchen').map((s) => s.amountCents)).toEqual([0, 0]);
    expect(sum(split.shares)).toBe(1000);
  });

  it('at 100 % gives the kitchen everything, even with nobody else ticked', () => {
    const split = splitTips(1000, 10_000, people.filter((p) => p.group === 'kitchen'));
    if (!split.ok) throw new Error('refused');
    expect([split.kitchenCents, split.staffCents]).toEqual([1000, 0]);
    expect(sum(split.shares)).toBe(1000);
  });

  it('splits a single cent without losing it', () => {
    const split = splitTips(1, 2000, people);
    if (!split.ok) throw new Error('refused');
    expect(sum(split.shares)).toBe(1);
    // 0.2 → 0 to the kitchen; the staff cent goes to the largest remainder, s1 by id over s2.
    expect(split.shares.find((s) => s.amountCents === 1)?.employeeId).toBe('s1');
  });

  it('refuses a kitchen share with nobody ticked as kitchen', () => {
    expect(splitTips(1000, 2000, people.map((p) => ({ ...p, group: 'staff' as const }))))
      .toEqual({ ok: false, error: 'group_without_hours', groups: ['kitchen'] });
  });

  it('refuses a staff share with nobody left in staff, and names both when both are empty', () => {
    expect(splitTips(1000, 2000, people.map((p) => ({ ...p, group: 'kitchen' as const }))))
      .toEqual({ ok: false, error: 'group_without_hours', groups: ['staff'] });
    expect(splitTips(1000, 2000, [])).toEqual({ ok: false, error: 'group_without_hours', groups: ['kitchen', 'staff'] });
  });

  it('refuses a group that is ticked but has zero minutes', () => {
    expect(splitTips(1000, 2000, [
      { employeeId: 'k', group: 'kitchen', minutes: 0 },
      { employeeId: 's', group: 'staff', minutes: 60 },
    ])).toEqual({ ok: false, error: 'group_without_hours', groups: ['kitchen'] });
  });

  it('sums exactly over many people for every split', () => {
    const many: TipPerson[] = Array.from({ length: 120 }, (_, n) => ({
      employeeId: id(n), group: n % 4 === 0 ? 'kitchen' : 'staff', minutes: 30 + ((n * 37) % 600),
    }));
    for (const [total, points] of [[1, 1], [9_999_999, 3333], [10_000_000, 9999], [12_345, 2000], [777, 5050]]) {
      const split = splitTips(total, points, many);
      if (!split.ok) throw new Error('refused');
      expect(sum(split.shares)).toBe(total);
      expect(sum(split.shares.filter((s) => s.group === 'kitchen'))).toBe(split.kitchenCents);
    }
  });
});
