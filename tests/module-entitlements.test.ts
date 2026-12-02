import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantModuleAccess } from './helpers/module-access';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('free modules under restricted RLS', () => {
  let client: typeof import('../db/client');
  let schema: typeof import('../db/schema');
  let periods: typeof import('../modules/scheduling/server/periods');
  let generator: typeof import('../modules/scheduling/server/generator/run');
  let shifts: typeof import('../modules/scheduling/server/employee-read');
  let attendance: typeof import('../modules/attendance/server/clock');
  let report: typeof import('../modules/attendance/server/report');
  let schedulingRead: typeof import('../modules/scheduling/server/attendance-read');
  let people: typeof import('../lib/people/employees');
  let privacy: typeof import('../lib/gdpr/portability');
  let getAttendance: typeof import('../app/api/employee/attendance/route').GET;
  let getPeriods: typeof import('../app/api/owner/periods/route').GET;
  const tenants = [0, 1].map(() => ({ id: randomUUID(), name: 'Entitlement test', subdomain: `entitlement-${randomUUID()}` }));
  const users = ['owner', 'employee'].map((role) => ({ id: randomUUID(), email: `${role}-${randomUUID()}@example.invalid` }));
  const locationId = randomUUID();
  const employeeId = randomUUID();
  const periodId = randomUUID();
  const roleId = randomUUID();
  const shiftId = randomUUID();
  const rootDomain = 'entitlements.example.invalid';
  let tokens: string[];

  function request(index = 0, host = `${tenants[0].subdomain}.${rootDomain}`) {
    return new NextRequest(`https://${host}/api/owner/periods`, {
      headers: { host, origin: `https://${host}`, cookie: `__Host-olek_session=${tokens[index]}` },
    });
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url!);
    vi.stubEnv('APP_ROOT_DOMAIN', rootDomain);
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    client = await import('../db/client');
    schema = await import('../db/schema');
    periods = await import('../modules/scheduling/server/periods');
    generator = await import('../modules/scheduling/server/generator/run');
    shifts = await import('../modules/scheduling/server/employee-read');
    attendance = await import('../modules/attendance/server/clock');
    report = await import('../modules/attendance/server/report');
    schedulingRead = await import('../modules/scheduling/server/attendance-read');
    people = await import('../lib/people/employees');
    privacy = await import('../lib/gdpr/portability');
    ({ GET: getAttendance } = await import('../app/api/employee/attendance/route'));
    ({ GET: getPeriods } = await import('../app/api/owner/periods/route'));
    const sessions = await import('../lib/auth/session');
    const { rows } = await client.pool.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    await client.db.insert(schema.business).values(tenants);
    await client.db.insert(schema.user).values(users);
    await client.withTenantContext(tenants[0].id, async (tx) => {
      await tx.insert(schema.membership).values(users.map((user, i) => ({ businessId: tenants[0].id, userId: user.id, role: i === 0 ? 'owner' as const : 'employee' as const })));
      await tx.insert(schema.location).values({ id: locationId, businessId: tenants[0].id, name: 'Main' });
      await tx.insert(schema.role).values({ id: roleId, businessId: tenants[0].id, name: 'Barista' });
      await tx.insert(schema.employee).values({ id: employeeId, businessId: tenants[0].id, userId: users[1].id, firstName: 'Kai', lastName: 'Test' });
      await tx.insert(schema.employeeLocation).values({ businessId: tenants[0].id, employeeId, locationId });
      await tx.insert(schema.schedulePeriod).values({ id: periodId, businessId: tenants[0].id, locationId, startDate: '2026-01-01', endDate: '2026-01-02', status: 'published' });
      await tx.execute(sql`insert into scheduling.shift (id, business_id, period_id, location_id, role_id, time_range)
        values (${shiftId}, ${tenants[0].id}, ${periodId}, ${locationId}, ${roleId}, tstzrange(now() - interval '1 hour', now() + interval '7 hours', '[)'))`);
      await tx.insert(schema.shiftAssignment).values({ businessId: tenants[0].id, shiftId, employeeId });
    });
    tokens = await Promise.all(users.map(async (user) => (await sessions.createSession(user.id)).token));
  });

  beforeEach(async () => {
    for (const tenant of tenants) await client.withTenantContext(tenant.id, async (tx) => {
      await tx.execute(sql`delete from public.paid_hours_source where business_id = ${tenant.id}`);
      await tx.execute(sql`insert into public.paid_hours_source (business_id, location_id, effective_from, source) select business_id, id, DATE '0001-01-01', 'clock-ins' from public.location where business_id = ${tenant.id} on conflict (business_id, location_id, effective_from) do update set source = excluded.source`);
      await tx.execute(sql`delete from public.business_modules where business_id = ${tenant.id}`);
      await tx.execute(sql`delete from public.module_entitlement where business_id = ${tenant.id}`);
      await tx.execute(sql`delete from attendance.time_entry where business_id = ${tenant.id}`);
    });
  });

  afterAll(async () => {
    if (client) {
      await client.pool.query('delete from business where id = any($1::uuid[])', [tenants.map((t) => t.id)]);
      await client.pool.query('delete from "user" where id = any($1::uuid[])', [users.map((u) => u.id)]);
      await client.pool.end();
    }
    vi.unstubAllEnvs();
  });

  it('serves scheduling, employee shifts and direct operations with no grant or subscription', async () => {
    expect(await periods.listPeriods(request())).toHaveProperty('periods');
    expect(await shifts.listMyShifts(request(1))).toHaveProperty('shifts');
    expect((await getPeriods(request())).status).toBe(200);
    expect((await getAttendance(request(1))).status).toBe(200);
    expect(await generator.generateSchedule({ businessId: tenants[1].id, periodId })).toEqual({ error: 'period_not_found' });
  });

  it('includes attendance reports, exports, kiosk devices, PINs and tips without purchase', async () => {
    const kiosk = await import('../modules/attendance/server/kiosk');
    const tips = await import('../modules/attendance/server/tips');
    const csv = await import('../modules/attendance/server/export');
    const range = { locationId, from: '2026-01-01', to: '2026-01-02' };
    expect(await kiosk.enrolKioskDevice(request(), { locationId, name: 'Tablet' })).toHaveProperty('device');
    expect(await kiosk.listKioskDevices(request())).toHaveProperty('devices');
    expect(await kiosk.setMyKioskPin(request(1), { pin: '1234' })).toEqual({ set: true });
    expect(await report.getDailyAttendance(request(), { date: range.from })).toHaveProperty('rows');
    expect(await report.getPeriodAttendance(request(), range)).toHaveProperty('employees');
    expect(await csv.exportPeriodCsv(request(), range)).toHaveProperty('csv');
    expect(await tips.getTipCandidates(request(), range)).toHaveProperty('people');
    expect(await tips.listTipPools(request(), { locationId })).toEqual({ pools: [] });
    expect(await tips.getTipPool(request(), randomUUID())).toEqual({ error: 'not_found' });
  });

  it('makes source selection owner-only and preserves clock-out when returning to schedule', async () => {
    const settings = await import('../lib/owner/settings');
    const { POST } = await import('../app/api/owner/settings/paid-hours-source/route');
    const save = (index: number, source: string) => {
      const headers = new Headers(request(index).headers);
      headers.set('content-type', 'application/json');
      return POST(new NextRequest(`https://${tenants[0].subdomain}.${rootDomain}/api/owner/settings/paid-hours-source`, { method: 'POST', headers, body: JSON.stringify({ paidHoursSource: source }) }));
    };
    expect((await save(0, 'invalid')).status).toBe(400);
    expect((await save(1, 'clock-ins')).status).toBe(403);
    await grantModuleAccess(client, tenants[0].id);
    expect(await settings.setOwnerPaidHoursSource(request(1), { paidHoursSource: 'clock-ins' })).toEqual({ error: 'forbidden' });
    await client.withTenantContext(tenants[0].id, (tx) => tx.execute(sql`update public.membership set role = 'location_manager' where business_id = ${tenants[0].id} and user_id = ${users[1].id}`));
    try {
      expect((await save(1, 'clock-ins')).status).toBe(403);
      expect(await settings.setOwnerPaidHoursSource(request(1), { paidHoursSource: 'clock-ins' })).toEqual({ error: 'forbidden' });
    } finally {
      await client.withTenantContext(tenants[0].id, (tx) => tx.execute(sql`update public.membership set role = 'employee' where business_id = ${tenants[0].id} and user_id = ${users[1].id}`));
    }
    expect(await settings.setOwnerPaidHoursSource(request(), { paidHoursSource: 'invalid' })).toEqual({ error: 'invalid_request' });
    expect(await settings.setOwnerPaidHoursSource(request(0, `${tenants[1].subdomain}.${rootDomain}`), { paidHoursSource: 'clock-ins' })).toHaveProperty('error');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
    try {
      const scheduled = await settings.setOwnerPaidHoursSource(request(), { paidHoursSource: 'schedule' });
      expect(scheduled).toMatchObject({ locations: [{ source: 'clock-ins', pending: { source: 'schedule', effectiveFrom: '2026-01-03' } }] });
      expect(await attendance.clockIn(request(1), {})).toHaveProperty('entry');
      expect(await attendance.clockOut(request(1), {})).toHaveProperty('entry');
      // A location with no published window running today switches tomorrow,
      // while re-selecting Main's current source cancels its pending change.
      const missingWindow = randomUUID();
      await client.withTenantContext(tenants[0].id, (tx) => tx.insert(schema.location).values({ id: missingWindow, businessId: tenants[0].id, name: 'No window' }));
      try {
        const expected = { locations: [
          { locationId, name: 'Main', source: 'clock-ins', pending: null },
          { locationId: missingWindow, name: 'No window', source: 'schedule', pending: { source: 'clock-ins', effectiveFrom: '2026-01-02' } },
        ] };
        expect(await settings.setOwnerPaidHoursSource(request(), { paidHoursSource: 'clock-ins' })).toEqual(expected);
        expect(await settings.getOwnerPaidHoursSource(request())).toEqual(expected);
      } finally {
        await client.withTenantContext(tenants[0].id, (tx) => tx.execute(sql`delete from public.location where id = ${missingWindow}`));
      }
      expect(await settings.setOwnerPaidHoursSource(request(), { paidHoursSource: 'schedule' })).toMatchObject({ locations: [{ source: 'clock-ins', pending: { source: 'schedule', effectiveFrom: '2026-01-03' } }] });
      expect(await attendance.clockIn(request(1), {})).toHaveProperty('entry');
      vi.setSystemTime(new Date('2026-01-03T10:00:00Z'));
      expect(await attendance.getMyToday(request(1))).toMatchObject({ open: { status: 'open' }, shifts: [], locations: [] });
      expect(await attendance.clockOut(request(1), {})).toMatchObject({ entry: { status: 'closed' } });
      expect(await attendance.clockIn(request(1), {})).toEqual({ error: 'clock_in_disabled' });
      expect(await attendance.getMyToday(request(1))).toEqual({ error: 'clock_in_disabled' });
      expect(await report.getDailyAttendance(request(), { date: '2026-01-01' })).toHaveProperty('rows');
    } finally { vi.useRealTimers(); }
  });

  it('retains clock and kiosk PIN controls when a legacy grant is removed', async () => {
    await grantModuleAccess(client, tenants[0].id, 'attendance');
    const kiosk = await import('../modules/attendance/server/kiosk');
    const corrections = await import('../modules/attendance/server/corrections');
    expect(await attendance.clockIn(request(1), {})).toHaveProperty('entry');
    expect(await attendance.clockOut(request(1), {})).toHaveProperty('entry');
    expect(await report.getDailyAttendance(request(), { date: '2026-01-01' })).toHaveProperty('rows');
    expect(await corrections.createEntry(request(), { employeeId, locationId, clockedInAt: '2026-01-01T08:00:00Z', clockedOutAt: '2026-01-01T09:00:00Z', reason: 'Forgot phone clock' })).toHaveProperty('entry');
    expect(await kiosk.setMyKioskPin(request(1), { pin: '1234' })).toEqual({ set: true });
    await client.withTenantContext(tenants[0].id, (tx) => tx.execute(sql`delete from public.business_modules where business_id = ${tenants[0].id}`));
    expect(await kiosk.setMyKioskPin(request(1), { pin: null })).toEqual({ set: false });
    expect(await kiosk.setMyKioskPin(request(1), { pin: '1234' })).toEqual({ set: true });
    expect(await kiosk.setEmployeeKioskPin(request(), employeeId, { pin: null })).toEqual({ set: false });
  });

  it('uses each employee location source on the effective local day', async () => {
    await grantModuleAccess(client, tenants[0].id);
    const second = randomUUID();
    await client.withTenantContext(tenants[0].id, async (tx) => {
      await tx.insert(schema.location).values({ id: second, businessId: tenants[0].id, name: 'Schedule location' });
      await tx.insert(schema.employeeLocation).values({ businessId: tenants[0].id, employeeId, locationId: second });
      await tx.execute(sql`insert into public.paid_hours_source (business_id, location_id, effective_from, source) values (${tenants[0].id}, ${second}, '2026-01-03', 'clock-ins')`);
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-02T10:00:00Z'));
      expect(await attendance.clockIn(request(1), { locationId: second })).toEqual({ error: 'clock_in_disabled' });
      expect(await attendance.getMyToday(request(1))).toMatchObject({ locations: [{ id: locationId }] });
      vi.setSystemTime(new Date('2026-01-03T10:00:00Z'));
      expect(await attendance.clockIn(request(1), { locationId: second })).toHaveProperty('entry');
      await attendance.clockOut(request(1), {});
    } finally {
      vi.useRealTimers();
      await client.withTenantContext(tenants[0].id, async (tx) => {
        await tx.execute(sql`delete from attendance.time_entry where location_id = ${second}`);
        await tx.execute(sql`delete from public.location where id = ${second}`);
      });
    }
  });

  it('starts a new location on the source every other location has, else on schedule', async () => {
    const locations = await import('../lib/people/locations');
    const history = (id: string) => client.withTenantContext(tenants[0].id, (tx) => tx.select({ effectiveFrom: schema.paidHoursSourceChange.effectiveFrom, source: schema.paidHoursSourceChange.source })
      .from(schema.paidHoursSourceChange).where(sql`business_id = ${tenants[0].id} and location_id = ${id}`));
    const created: string[] = [];
    try {
      // Main alone is on clock-ins (beforeEach), so the new location follows it.
      const first = await locations.createLocation(request(), { name: 'Follows Main', accountingPeriodWeeks: 4 });
      if (!('location' in first)) throw new Error('location not created');
      created.push(first.location.id);
      expect(await history(first.location.id)).toEqual([{ effectiveFrom: '0001-01-01', source: 'clock-ins' }]);
      // Locations that differ leave the next one on schedule.
      await client.withTenantContext(tenants[0].id, (tx) => tx.execute(sql`update public.paid_hours_source set source = 'schedule' where business_id = ${tenants[0].id} and location_id = ${first.location.id}`));
      const second = await locations.createLocation(request(), { name: 'Mixed', accountingPeriodWeeks: 4 });
      if (!('location' in second)) throw new Error('location not created');
      created.push(second.location.id);
      expect(await history(second.location.id)).toEqual([{ effectiveFrom: '0001-01-01', source: 'schedule' }]);
    } finally {
      await client.withTenantContext(tenants[0].id, (tx) => tx.execute(sql`delete from public.location where business_id = ${tenants[0].id} and id = any(${sql.param(created)}::uuid[])`));
    }
  });

  it('keeps new work, open entries and shared services available after trials and subscriptions expire', async () => {
    await client.withTenantContext(tenants[0].id, async tx => {
      await tx.execute(sql`insert into public.business_modules (business_id, module_name, kind, valid_until) values
        (${tenants[0].id}, 'scheduling', 'trial', now() - interval '1 day'),
        (${tenants[0].id}, 'attendance', 'complimentary', now() - interval '1 day')`);
      await tx.execute(sql`insert into public.module_entitlement (business_id, module_name, source, valid_until)
        values (${tenants[0].id}, 'scheduling', 'stripe', now() - interval '1 day')`);
    });
    expect(await periods.listPeriods(request())).toHaveProperty('periods');
    expect(await shifts.listMyShifts(request(1))).toHaveProperty('shifts');
    expect((await getPeriods(request())).status).toBe(200);
    const shiftsHere = await client.withTenantContext(tenants[0].id, tx => schedulingRead.listPublishedShifts(tx, tenants[0].id, {
      from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000),
    }));
    expect(shiftsHere.map(shift => shift.shiftId)).toContain(shiftId);
    expect(await attendance.clockIn(request(1), {})).toHaveProperty('entry');
    expect(await attendance.getMyToday(request(1))).toMatchObject({ open: { status: 'open' } });
    expect(await attendance.clockOut(request(1), {})).toMatchObject({ entry: { status: 'closed' } });
    expect(await people.listEmployees(request())).toHaveProperty('employees');
    expect(await privacy.exportMyData(request(1))).toHaveProperty('export');
  });

  it('scopes free access to the actual host, membership and role', async () => {
    const forged = request();
    forged.headers.set('x-tenant-business-id', tenants[1].id);
    const result = await periods.listPeriods(forged);
    expect(result).toHaveProperty('periods');
    if ('periods' in result) expect(result.periods.map(p => p.id)).toEqual([periodId]);
    expect(await periods.listPeriods(request(0, `${tenants[1].subdomain}.${rootDomain}`))).toEqual({ error: 'forbidden' });
    expect(await periods.listPeriods(request(1))).toEqual({ error: 'forbidden' });
  });
});
