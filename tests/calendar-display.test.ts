import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CALENDAR_DISPLAYS, effectiveCalendarDisplay, isCalendarDisplay } from '../lib/owner/calendar-display';
import { grantModuleAccess } from './helpers/module-access';
import { seedTenant, type TenantSeed } from './fixtures/db';

describe('calendar display choice (M35-WP2)', () => {
  it('lists the three choices and rejects anything else', () => {
    expect(CALENDAR_DISPLAYS).toEqual(['times', 'names_all_day', 'names_in_slots']);
    expect(isCalendarDisplay('names_all_day')).toBe(true);
    for (const value of ['', 'Times', 'names', null, undefined, 1]) expect(isCalendarDisplay(value), String(value)).toBe(false);
  });

  it('applies only with exactly one location', () => {
    expect(effectiveCalendarDisplay('names_all_day', 1)).toBe('names_all_day');
    expect(effectiveCalendarDisplay('names_in_slots', 1)).toBe('names_in_slots');
    expect(effectiveCalendarDisplay('names_all_day', 2)).toBe('times');
    expect(effectiveCalendarDisplay('names_all_day', 0)).toBe('times');
    expect(effectiveCalendarDisplay('garbage', 1)).toBe('times');
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('calendar display with restricted database role', () => {
  let client: typeof import('../db/client');
  let schema: typeof import('../db/schema');
  let read: typeof import('../lib/owner/calendar-display-read');
  let calendar: typeof import('../modules/scheduling/server/calendar-read');
  let post: typeof import('../app/api/owner/settings/calendar-display/route').POST;
  let a: TenantSeed;
  let b: TenantSeed;
  const rootDomain = 'calendar-display.example.invalid';
  const cookieName = '__Host-olek_session';

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url!);
    vi.stubEnv('APP_ROOT_DOMAIN', rootDomain);
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    client = await import('../db/client');
    schema = await import('../db/schema');
    const sessions = await import('../lib/auth/session');
    read = await import('../lib/owner/calendar-display-read');
    calendar = await import('../modules/scheduling/server/calendar-read');
    ({ POST: post } = await import('../app/api/owner/settings/calendar-display/route'));
    const { rows } = await client.pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    a = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'display-a', owner: { sessions }, manager: { sessions } });
    b = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'display-b', owner: { sessions } });
    await grantModuleAccess(client, a.businessId);
  });

  afterAll(async () => {
    await client?.pool.end();
    vi.unstubAllEnvs();
  });

  const save = (body: unknown, token: string | null, host: string) => post(new NextRequest('https://internal.invalid/api/owner/settings/calendar-display', {
    method: 'POST',
    headers: { host, origin: `https://${host}`, 'content-type': 'application/json', ...(token ? { cookie: `${cookieName}=${token}` } : {}) },
    body: JSON.stringify(body),
  }));
  const stored = async (tenant: TenantSeed) => (await client.db.select({ value: schema.business.calendarDisplay })
    .from(schema.business).where(eq(schema.business.id, tenant.businessId)))[0].value;
  const effective = (tenant: TenantSeed) => client.withTenantContext(tenant.businessId, (tx) => read.readCalendarDisplay(tx, tenant.businessId));

  it('starts as times, today\'s behaviour, for every business', async () => {
    expect(await stored(a)).toBe('times');
    expect(await effective(a)).toEqual({ stored: 'times', locations: 1, effective: 'times' });
  });

  it('saves the owner\'s choice on their own business only', async () => {
    const response = await save({ calendarDisplay: 'names_all_day' }, a.ownerToken, a.host);
    expect([response.status, await response.json()]).toEqual([200, { calendarDisplay: 'names_all_day' }]);
    expect(await stored(a)).toBe('names_all_day');
    expect(await stored(b)).toBe('times');
  });

  it('refuses another tenant\'s owner, a manager, no session and a value that is not a choice', async () => {
    // A's owner has no role on B's host: B stays as it was.
    expect((await save({ calendarDisplay: 'names_in_slots' }, a.ownerToken, b.host)).status).toBe(403);
    expect(await stored(b)).toBe('times');
    // The body cannot name another business: the tenant comes from the host and session.
    await save({ calendarDisplay: 'names_in_slots', businessId: b.businessId }, a.ownerToken, a.host);
    expect(await stored(b)).toBe('times');
    expect(await stored(a)).toBe('names_in_slots');
    expect((await save({ calendarDisplay: 'names_all_day' }, a.managerToken, a.host)).status).toBe(403);
    expect((await save({ calendarDisplay: 'names_all_day' }, null, a.host)).status).toBe(401);
    expect((await save({ calendarDisplay: 'bold' }, a.ownerToken, a.host)).status).toBe(400);
    expect((await save({}, a.ownerToken, a.host)).status).toBe(400);
    expect(await stored(a)).toBe('names_in_slots');
  });

  it('is ignored, behaving as times, once the business has a second location, and returns if it is removed', async () => {
    expect(await effective(a)).toEqual({ stored: 'names_in_slots', locations: 1, effective: 'names_in_slots' });
    const second = randomUUID();
    await client.withTenantContext(a.businessId, (tx) => tx.insert(schema.location).values({ id: second, businessId: a.businessId, name: 'Kiosk' }));
    expect(await effective(a)).toEqual({ stored: 'names_in_slots', locations: 2, effective: 'times' });
    // The owner's calendar reads the same rule.
    const request = new NextRequest('https://internal.invalid/owner/periods', { headers: { host: a.host, cookie: `${cookieName}=${a.ownerToken}` } });
    const two = await calendar.getCalendar(request, a.locationId, '2026-10-01', '2026-10-31');
    if ('error' in two) throw new Error(two.error);
    expect(two.calendar.display).toBe('times');
    await client.withTenantContext(a.businessId, (tx) => tx.delete(schema.location).where(eq(schema.location.id, second)));
    const one = await calendar.getCalendar(request, a.locationId, '2026-10-01', '2026-10-31');
    if ('error' in one) throw new Error(one.error);
    expect(one.calendar.display).toBe('names_in_slots');
  });

  it('counts only the business\'s own locations, whichever business the context names', async () => {
    // B has one location; counted from A's context it would be none, never A's.
    expect((await client.withTenantContext(a.businessId, (tx) => read.readCalendarDisplay(tx, b.businessId))).locations).toBe(0);
  });

  it('refuses a value outside the three choices at the database', async () => {
    await expect(client.db.execute(sql`update public.business set calendar_display = 'bold' where id = ${b.businessId}`)).rejects.toThrow();
  });
});
