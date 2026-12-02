import { describe, expect, it } from 'vitest';
import { fromLocal } from '../modules/scheduling/rules/zoned';
import { hoursFor, payForSalaried, type RatedInterval, type Terms } from '../modules/scheduling/server/payroll/hours';
import { DEFAULT_PAY_POLICY, payRules } from '../modules/scheduling/server/payroll/pay-policy';
import { agreedRate, effectiveRate, rateInForce, salaryInForce, type RateEntry } from '../modules/scheduling/server/payroll/rates';

// Monthly salary (ADR 0046), pure. March 2026 in Estonia has 22 working days
// and no public holiday, so full time agrees 176 h and a salary of 2200 is
// worth 12.50 an hour. Every rule here is one to verify with an accountant.

const zone = 'Europe/Tallinn';
const at = (date: string, hhmm: string) => fromLocal(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), zone);
const work = (date: string, from: string, toDate: string, to: string, rate: string | null = null): RatedInterval =>
  ({ start: at(date, from), end: at(toDate, to), rate });
const march = { from: '2026-03-01', to: '2026-03-31' };
const fullTime: Terms = { contractWeeklyHours: 40, summedWorkingTime: false };
const weekly = payRules('ET', DEFAULT_PAY_POLICY.ET, 'week')!;
const monthly = payRules('ET', DEFAULT_PAY_POLICY.ET, 'month')!;
const salaryFrom = (from: string, salary = '2200') => (date: string) => (date >= from ? salary : null);

function pay(intervals: RatedInterval[], salaryOn: (date: string) => string | null, terms = fullTime, rules = weekly, window = march, share = 1) {
  const hours = hoursFor(intervals, window, zone, terms, rules);
  return payForSalaried(hours, intervals, window, zone, terms, rules, salaryOn, share);
}

describe('monthly salary pay', () => {
  it('pays the whole salary for a whole month, and night work on top at salary ÷ agreed hours', () => {
    expect(pay([work('2026-03-10', '22:00', '2026-03-11', '06:00')], salaryFrom('2026-01-01'))).toEqual({
      salary: '2200.00', varies: false,
      pay: { baseCents: 220_000, nightCents: 2_500, holidayCents: 0, overtimeCents: 0, grossCents: 222_500 },
    });
  });

  it('pays the salary whatever the hours: one short shift earns the same base', () => {
    expect(pay([work('2026-03-10', '09:00', '2026-03-10', '10:00')], salaryFrom('2026-01-01')).pay)
      .toMatchObject({ baseCents: 220_000, grossCents: 220_000 });
  });

  it('pays overtime hours on top of the salary, which covers only the agreed hours, plus the supplement', () => {
    const week = ['09', '10', '11', '12', '13'].map((day) => work(`2026-03-${day}`, '08:00', `2026-03-${day}`, '18:00'));
    // Fifty hours against forty: ten at 12.50, and +50 % on them.
    expect(pay(week, salaryFrom('2026-01-01')).pay)
      .toEqual({ baseCents: 220_000 + 12_500, nightCents: 0, holidayCents: 0, overtimeCents: 6_250, grossCents: 238_750 });
  });

  it('pays a part month by its working days: from the 16th, 12 of 22', () => {
    expect(pay([work('2026-03-17', '08:00', '2026-03-17', '16:00')], salaryFrom('2026-03-16')))
      .toMatchObject({ salary: '2200.00', varies: false, pay: { baseCents: 120_000 } });
  });

  it('pays the public holiday supplement on the hourly value of a month with a holiday and a shortened day', () => {
    // February 2026: 19 working days, the 23rd three hours short, so 149 h; 2235 ÷ 149 = 15.00.
    const february = { from: '2026-02-01', to: '2026-02-28' };
    expect(pay([work('2026-02-24', '08:00', '2026-02-24', '16:00')], salaryFrom('2026-01-01', '2235'), fullTime, weekly, february).pay)
      .toEqual({ baseCents: 223_500, nightCents: 0, holidayCents: 12_000, overtimeCents: 0, grossCents: 235_500 });
  });

  it('reads the agreed hours as a month on a monthly business', () => {
    // 160 h a month: 2200 ÷ 160 = 13.75, eight night hours at +25 %.
    const terms: Terms = { contractWeeklyHours: 160, summedWorkingTime: false };
    expect(pay([work('2026-03-10', '22:00', '2026-03-11', '06:00')], salaryFrom('2026-01-01'), terms, monthly).pay)
      .toMatchObject({ baseCents: 220_000, nightCents: 2_750 });
  });

  it('pays the share of the salary the location is of the work', () => {
    expect(pay([work('2026-03-10', '08:00', '2026-03-10', '16:00')], salaryFrom('2026-01-01'), fullTime, weekly, march, 0.5).pay)
      .toMatchObject({ baseCents: 110_000 });
  });

  it('prices work before a salary starts by the hour, and the row then varies', () => {
    const intervals = [work('2026-03-10', '08:00', '2026-03-10', '16:00', '10.00'), work('2026-03-17', '08:00', '2026-03-17', '16:00')];
    expect(pay(intervals, salaryFrom('2026-03-16'))).toMatchObject({ salary: null, varies: true, pay: { baseCents: 8_000 + 120_000 } });
    // Hourly work without a rate leaves the whole row unpriced.
    expect(pay([{ ...intervals[0], rate: null }, intervals[1]], salaryFrom('2026-03-16')).pay).toBeNull();
  });

  it('without agreed hours pays the salary, and leaves the row unpriced only when a supplement needs the hourly value', () => {
    const none: Terms = { contractWeeklyHours: null, summedWorkingTime: false };
    expect(pay([work('2026-03-10', '08:00', '2026-03-10', '16:00')], salaryFrom('2026-01-01'), none).pay)
      .toMatchObject({ baseCents: 220_000, grossCents: 220_000 });
    expect(pay([work('2026-03-10', '22:00', '2026-03-11', '06:00')], salaryFrom('2026-01-01'), none))
      .toEqual({ salary: '2200.00', varies: false, pay: null });
  });
});

describe('salary in the rate book', () => {
  const book: RateEntry[] = [
    { employeeId: null, roleId: 'barista', rate: '9.00', from: '2026-01-01' },
    { employeeId: 'ann', roleId: null, rate: '12.00', from: '2026-01-01' },
    { employeeId: 'ann', roleId: null, rate: '2500.00', per: 'month', from: '2026-03-01' },
  ];

  it('is a salary from its day, never an hourly rate, so hourly reads fall through to the role', () => {
    expect(salaryInForce(book, 'ann', '2026-02-28')).toBeNull();
    expect(salaryInForce(book, 'ann', '2026-03-01')).toBe('2500.00');
    expect(rateInForce(book, { employeeId: 'ann', roleId: null }, '2026-02-28')).toBe('12.00');
    expect(rateInForce(book, { employeeId: 'ann', roleId: null }, '2026-03-01')).toBeNull();
    expect(effectiveRate(book, { employeeId: 'ann', roleId: 'barista', date: '2026-03-01' })).toBe('9.00');
    expect(agreedRate(book, 'ann', [], '2026-03-01')).toBeNull();
  });
});
