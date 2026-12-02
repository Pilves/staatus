import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AVERAGE_MONTH_WEEKS, isHoursBasis, maxHours, perWeek } from '../lib/people/hours-basis';
import { withinMaxHours } from '../modules/scheduling/rules/max-hours';
import { seedTenant, seedPeriod, seedShift, type TenantSeed } from './fixtures/db';

describe('hours basis (M42-WP1, ADR 0045)', () => {
  it('accepts week and month only', () => {
    expect(isHoursBasis('week')).toBe(true);
    expect(isHoursBasis('month')).toBe(true);
    for (const value of ['', 'Week', 'year', null, 4]) expect(isHoursBasis(value), String(value)).toBe(false);
  });

  it('keeps a weekly figure and spreads a monthly one over the month', () => {
    expect(perWeek(40, 'week', 31 / 7)).toBe(40);
    expect(perWeek(null, 'month')).toBeNull();
    expect(perWeek(160, 'month')).toBeCloseTo(160 / AVERAGE_MONTH_WEEKS);
    expect([maxHours('week'), maxHours('month')]).toEqual([52, 225]);
  });

  it('caps a calendar-month window at exactly the monthly limit, whatever its length', () => {
    for (const [from, to] of [['2026-02-01', '2026-03-01'], ['2026-03-01', '2026-04-01']]) {
      const window = { start: new Date(`${from}T00:00:00Z`), end: new Date(`${to}T00:00:00Z`) };
      const weeks = (window.end.getTime() - window.start.getTime()) / 604_800_000;
      const weekly = perWeek(160, 'month', weeks);
      const shift = (hours: number) => ({ start: window.start, end: new Date(window.start.getTime() + hours * 3_600_000) });
      expect(withinMaxHours(shift(160), [], window, weekly, weeks)).toBe(true);
      expect(withinMaxHours(shift(160.5), [], window, weekly, weeks)).toBe(false);
    }
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('hours basis with restricted database role', () => {
  let client: typeof import('../db/client');
  let schema: typeof import('../db/schema');
  let load: typeof import('../modules/scheduling/server/generator/load');
  let employees: typeof import('../lib/people/employees');
  let post: typeof import('../app/api/owner/settings/hours-basis/route').POST;
  let a: TenantSeed;
  let b: TenantSeed;
  const rootDomain = 'hours-basis.example.invalid';
  const cookieName = '__Host-olek_session';

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url!);
    vi.stubEnv('APP_ROOT_DOMAIN', rootDomain);
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    client = await import('../db/client');
    schema = await import('../db/schema');
    const sessions = await import('../lib/auth/session');
    load = await import('../modules/scheduling/server/generator/load');
    employees = await import('../lib/people/employees');
    ({ POST: post } = await import('../app/api/owner/settings/hours-basis/route'));
    a = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'basis-a', employees: 1, employeeMaxWeeklyHours: 40, owner: { sessions }, manager: { sessions } });
    b = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'basis-b', employees: 1, employeeMaxWeeklyHours: 40, owner: { sessions } });
    for (const tenant of [a, b]) {
      await client.withTenantContext(tenant.businessId, (tx) => tx.execute(sql`
        update public.employee set min_weekly_hours = 20, desired_weekly_hours = 30, contract_weekly_hours = 40 where business_id = ${tenant.businessId}
      `));
    }
    // The default calendar-month window.
    await client.withTenantContext(a.businessId, (tx) => tx.execute(sql`
      update public.location set accounting_period_weeks = null where business_id = ${a.businessId}
    `));
  });

  afterAll(async () => {
    await client?.pool.end();
    vi.unstubAllEnvs();
  });

  const save = (body: unknown, token: string | null, host: string) => post(new NextRequest('https://internal.invalid/api/owner/settings/hours-basis', {
    method: 'POST',
    headers: { host, origin: `https://${host}`, 'content-type': 'application/json', ...(token ? { cookie: `${cookieName}=${token}` } : {}) },
    body: JSON.stringify(body),
  }));
  const basis = async (tenant: TenantSeed) => (await client.db.select({ value: schema.business.hoursBasis })
    .from(schema.business).where(eq(schema.business.id, tenant.businessId)))[0].value;
  const limits = (tenant: TenantSeed) => client.withTenantContext(tenant.businessId, async (tx) =>
    (await tx.select({ min: schema.employee.minWeeklyHours, max: schema.employee.maxWeeklyHours, desired: schema.employee.desiredWeeklyHours, agreed: schema.employee.contractWeeklyHours })
      .from(schema.employee).where(eq(schema.employee.businessId, tenant.businessId)))[0]);
  const person = (hours: number) => ({
    firstName: 'Emp1', lastName: 'Test', email: null, phone: null, isMinor: false, compulsoryEducation: false, dateOfBirth: null,
    minWeeklyHours: null, maxWeeklyHours: hours, summedWorkingTime: false, locationIds: [a.locationId], roleIds: [a.roleId],
  });
  const write = (hours: number) => client.withTenantContext(a.businessId, (tx) =>
    employees.writeEmployeeUpdate(tx, a.businessId, a.employeeIds[0], person(hours)));

  it('starts weekly and holds a weekly business to 52 h', async () => {
    expect(await basis(a)).toBe('week');
    expect(await write(60)).toEqual({ error: 'invalid_request' });
  });

  it('refuses a manager and anything but week or month', async () => {
    expect((await save({ hoursBasis: 'month' }, a.managerToken, a.host)).status).toBe(403);
    expect((await save({ hoursBasis: 'year' }, a.ownerToken, a.host)).status).toBe(400);
    expect(await basis(a)).toBe('week');
  });

  it('converts every figure of the owner\'s own business when switching to monthly', async () => {
    const response = await save({ hoursBasis: 'month' }, a.ownerToken, a.host);
    expect([response.status, await response.json()]).toEqual([200, { hoursBasis: 'month' }]);
    expect(await basis(a)).toBe('month');
    expect(await limits(a)).toEqual({ min: 87, max: 173, desired: 130, agreed: '173.5' });
    // Another business is untouched.
    expect(await basis(b)).toBe('week');
    expect(await limits(b)).toEqual({ min: 20, max: 40, desired: 30, agreed: '40.0' });
    // Saving the same basis again changes nothing.
    await save({ hoursBasis: 'month' }, a.ownerToken, a.host);
    expect(await limits(a)).toEqual({ min: 87, max: 173, desired: 130, agreed: '173.5' });
  });

  it('caps a calendar-month window at the monthly figure in the generator snapshot', async () => {
    const periodId = randomUUID();
    await client.withTenantContext(a.businessId, (tx) => tx.execute(sql`
      insert into scheduling.schedule_period (id, business_id, location_id, start_date, end_date, status, version)
      values (${periodId}, ${a.businessId}, ${a.locationId}, '2027-02-01', '2027-02-28', 'draft', 1)
    `));
    const snapshot = await client.withTenantContext(a.businessId, (tx) => load.loadSnapshot(tx, a.businessId, periodId));
    const [row] = snapshot.employees;
    expect(snapshot.hoursBasis).toBe('month');
    expect(snapshot.accountingPeriodWeeks).toBe(4);
    expect(row.maxWeeklyHours! * snapshot.accountingPeriodWeeks).toBeCloseTo(173);
    expect(row.minWeeklyHours! * snapshot.accountingPeriodWeeks).toBeCloseTo(87);
  });

  it('checks all of a partial schedule’s calendar month, including another period', async () => {
    const subject = await seedPeriod(client, schema, a.businessId, a.locationId, { startDate: '2027-03-01', endDate: '2027-03-07', status: 'draft' });
    const other = await seedPeriod(client, schema, a.businessId, a.locationId, { startDate: '2027-03-22', endDate: '2027-03-31', status: 'published' });
    const shift = await seedShift(client, schema, a.businessId, { periodId: other.periodId, locationId: a.locationId, roleId: a.roleId, employeeId: a.employeeIds[0], startsAt: '2027-03-30T08:00:00Z', endsAt: '2027-03-30T16:00:00Z' });
    const snapshot = await client.withTenantContext(a.businessId, tx => load.loadSnapshot(tx, a.businessId, subject.periodId));
    expect(snapshot.accountingPeriodWeeks).toBe(31 / 7);
    expect(snapshot.accountingWindow.start.toISOString()).toBe('2027-02-28T22:00:00.000Z');
    expect(snapshot.accountingWindow.end.toISOString()).toBe('2027-03-31T21:00:00.000Z');
    const worked = snapshot.worked.filter(row => row.employeeId === a.employeeIds[0]);
    expect(worked.some(row => row.shiftId === shift)).toBe(true);
    const limit = snapshot.employees[0].maxWeeklyHours!;
    expect(limit * snapshot.accountingPeriodWeeks).toBeCloseTo(173);
    const candidate = { start: new Date('2027-03-01T08:00:00Z'), end: new Date('2027-03-08T06:00:00Z') }; // 166 h plus the later 8 h exceeds 173 h.
    expect(withinMaxHours(candidate, worked, snapshot.accountingWindow, limit, snapshot.accountingPeriodWeeks)).toBe(false);
    expect(withinMaxHours(candidate, [], snapshot.accountingWindow, limit, snapshot.accountingPeriodWeeks)).toBe(true);
  });

  it('accepts a monthly limit above 52 and converts back to weekly', async () => {
    expect('employee' in await write(173)).toBe(true);
    expect(await write(226)).toEqual({ error: 'invalid_request' });
    expect((await save({ hoursBasis: 'week' }, a.ownerToken, a.host)).status).toBe(200);
    expect(await limits(a)).toEqual({ min: null, max: 40, desired: 30, agreed: '40.0' });
  });
});
