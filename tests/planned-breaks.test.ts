import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedPeriod, seedShift, seedTenant, type TenantSeed } from './fixtures/db';
import { grantModuleAccess } from './helpers/module-access';

const url = process.env.TEST_DATABASE_URL;

/**
 * Planned breaks (, ADR 0059) against a real database as the restricted
 * role: a new shift takes the business's rule, an edited break is carried to
 * the next version and read there as a change, payroll on the schedule source
 * and the labour cost leave the break unpaid while clock-ins are paid as
 * clocked, and the compliance report names a long shift without § 47's break.
 */
describe.skipIf(!url)('planned breaks against the database', () => {
  let client: typeof import('../db/client');
  let schema: typeof import('../db/schema');
  let sessions: typeof import('../lib/auth/session');
  let draft: typeof import('../modules/scheduling/server/draft');
  let breaks: typeof import('../modules/scheduling/server/shift-break');
  let settings: typeof import('../lib/owner/settings');
  let publish: typeof import('../modules/scheduling/server/publish');
  let periods: typeof import('../modules/scheduling/server/periods');
  let review: typeof import('../modules/scheduling/server/review');
  let labour: typeof import('../modules/scheduling/server/payroll/labour-cost');
  let payroll: typeof import('../modules/scheduling/server/payroll/export');
  let compliance: typeof import('../modules/scheduling/server/compliance');

  const rootDomain = 'breaks.example.invalid';
  let target: TenantSeed;
  let clocked: TenantSeed;

  const request = (t: TenantSeed = target) => new NextRequest('https://internal.invalid/owner/schedule', {
    headers: { host: t.host, origin: `https://${t.host}`, cookie: `__Host-olek_session=${t.ownerToken}` },
  });

  /** A shift's stored break. */
  async function breakOf(t: TenantSeed, shiftId: string): Promise<number> {
    const { rows } = await client.withTenantContext(t.businessId, (tx) =>
      tx.execute(sql`select break_minutes from scheduling.shift where business_id = ${t.businessId} and id = ${shiftId}`));
    return Number(rows[0].break_minutes);
  }

  async function shiftsOf(t: TenantSeed, periodId: string) {
    const { rows } = await client.withTenantContext(t.businessId, (tx) => tx.execute(sql`
      select s.id, s.break_minutes, a.employee_id from scheduling.shift s
      left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      where s.business_id = ${t.businessId} and s.period_id = ${periodId}
    `));
    return rows.map((row) => ({ id: String(row.id), breakMinutes: Number(row.break_minutes), employeeId: row.employee_id === null ? null : String(row.employee_id) }));
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url!);
    vi.stubEnv('APP_ROOT_DOMAIN', rootDomain);
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    client = await import('../db/client');
    schema = await import('../db/schema');
    sessions = await import('../lib/auth/session');
    draft = await import('../modules/scheduling/server/draft');
    breaks = await import('../modules/scheduling/server/shift-break');
    settings = await import('../lib/owner/settings');
    publish = await import('../modules/scheduling/server/publish');
    periods = await import('../modules/scheduling/server/periods');
    review = await import('../modules/scheduling/server/review');
    labour = await import('../modules/scheduling/server/payroll/labour-cost');
    payroll = await import('../modules/scheduling/server/payroll/export');
    compliance = await import('../modules/scheduling/server/compliance');

    const { rows } = await client.pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });

    // The owner decision's rule: 30 minutes on a shift longer than six hours.
    const rule = { minutes: 30, afterMinutes: 360 };
    target = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'breaks', employeeNames: ['Ann Aru'], breakRule: rule, owner: { sessions } });
    clocked = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'breaks-clock', employeeNames: ['Cai Clock'], breakRule: rule, owner: { sessions } });
    for (const t of [target, clocked]) {
      await grantModuleAccess(client, t.businessId);
      await client.withTenantContext(t.businessId, async (tx) => {
        // Calendar months (ADR 0023), so a month's period is a payroll period.
        await tx.execute(sql`update public.location set accounting_period_weeks = null where id = ${t.locationId}`);
        await tx.execute(sql`insert into scheduling.pay_rate (business_id, employee_id, rate, effective_from) values (${t.businessId}, ${t.employeeIds[0]}, 10.00, '1970-01-01')`);
      });
    }
  });

  afterAll(async () => {
    await client?.pool.end();
    vi.unstubAllEnvs();
  });

  it('gives a business the rule by default, and a new shift the rule\'s break for its length', async () => {
    const bare = randomUUID();
    await client.db.execute(sql`insert into public.business (id, name, subdomain, jurisdiction) values (${bare}, 'Bare', ${`breaks-bare-${bare.slice(0, 8)}`}, 'ET')`);
    const { rows } = await client.db.execute(sql`select default_break_minutes, break_after_minutes from public.business where id = ${bare}`);
    expect(rows[0]).toEqual({ default_break_minutes: 30, break_after_minutes: 360 });

    // June: Tallinn is UTC+3, so 05:00Z is 08:00.
    const { periodId } = await seedPeriod(client, schema, target.businessId, target.locationId, { startDate: '2026-06-01', endDate: '2026-06-30', status: 'draft' });
    const create = async (startsAt: string, endsAt: string) => {
      const result = await draft.createShift(request(), periodId, { roleId: target.roleId, startsAt, endsAt });
      if (!('shift' in result)) throw new Error(`createShift failed: ${result.error}`);
      return result.shift.id;
    };
    const eight = await create('2026-06-02T05:00:00Z', '2026-06-02T13:00:00Z');
    const six = await create('2026-06-03T05:00:00Z', '2026-06-03T11:00:00Z');
    expect(await breakOf(target, eight)).toBe(30);
    expect(await breakOf(target, six)).toBe(0);

    // A new rule applies to shifts planned afterwards, never to one already planned.
    expect(await settings.setOwnerBreakRule(request(), { minutes: 45, afterMinutes: 480 })).toEqual({ breakRule: { minutes: 45, afterMinutes: 480 } });
    const nine = await create('2026-06-04T05:00:00Z', '2026-06-04T14:00:00Z');
    expect(await breakOf(target, nine)).toBe(45);
    expect(await breakOf(target, await create('2026-06-05T05:00:00Z', '2026-06-05T13:00:00Z'))).toBe(0);
    expect(await breakOf(target, eight)).toBe(30);
    // A break as long as the shifts it lands on is refused.
    expect(await settings.setOwnerBreakRule(request(), { minutes: 60, afterMinutes: 60 })).toEqual({ error: 'invalid_request' });
    expect(await settings.setOwnerBreakRule(request(), { minutes: 30, afterMinutes: 360 })).toEqual({ breakRule: { minutes: 30, afterMinutes: 360 } });
  });

  it('carries an edited break to the next version, and reads a new break there as a change', async () => {
    const ann = target.employeeIds[0];
    const { periodId: v1 } = await seedPeriod(client, schema, target.businessId, target.locationId, { startDate: '2026-05-01', endDate: '2026-05-31', status: 'draft' });
    const shiftId = await seedShift(client, schema, target.businessId, {
      periodId: v1, locationId: target.locationId, roleId: target.roleId,
      startsAt: '2026-05-12T05:00:00Z', endsAt: '2026-05-12T13:00:00Z', employeeId: ann,
    });
    const saved = await breaks.setShiftBreak(request(), v1, shiftId, { breakMinutes: 45 });
    expect(saved).toMatchObject({ breakMinutes: 45, history: { id: expect.any(String) } });
    const { rows: [edited] } = await client.withTenantContext(target.businessId, (tx) =>
      tx.execute(sql`select break_minutes, is_manual_override from scheduling.shift where id = ${shiftId} and business_id = ${target.businessId}`));
    expect(edited).toEqual({ break_minutes: 45, is_manual_override: true });

    expect(await publish.publishPeriod(request(), v1)).toMatchObject({ period: { id: v1 } });
    // The published version is never written to.
    expect(await breaks.setShiftBreak(request(), v1, shiftId, { breakMinutes: 30 })).toEqual({ error: 'period_not_draft' });

    const next = await periods.createNextVersion(request(), v1);
    if (!('period' in next)) throw new Error(`next version failed: ${next.error}`);
    const [copy] = await shiftsOf(target, next.period.id);
    expect(copy).toEqual({ id: expect.any(String), breakMinutes: 45, employeeId: ann });
    expect(copy.id).not.toBe(shiftId);

    // Unchanged, the copy is no change; a new break is, for its holder.
    const before = await review.getReviewDiff(request(), next.period.id);
    if (!('review' in before)) throw new Error('review failed');
    expect([before.review.diff.added, before.review.diff.changed, before.review.diff.removed]).toEqual([[], [], []]);
    expect(await breaks.setShiftBreak(request(), next.period.id, copy.id, { breakMinutes: 30 })).toMatchObject({ breakMinutes: 30 });
    const after = await review.getReviewDiff(request(), next.period.id);
    if (!('review' in after)) throw new Error('review failed');
    expect(after.review.diff.added).toEqual([expect.objectContaining({ shiftId: copy.id, employeeId: ann, breakMinutes: 30 })]);
    expect(after.review.diff.removed).toEqual([expect.objectContaining({ shiftId, employeeId: ann, breakMinutes: 45 })]);
    expect(after.review.diff.changed).toEqual([]);
  });

  it('refuses a break as long as the shift, a malformed one and another tenant\'s shift', async () => {
    const { periodId } = await seedPeriod(client, schema, target.businessId, target.locationId, { startDate: '2026-07-01', endDate: '2026-07-31', status: 'draft' });
    const shiftId = await seedShift(client, schema, target.businessId, {
      periodId, locationId: target.locationId, roleId: target.roleId, startsAt: '2026-07-02T05:00:00Z', endsAt: '2026-07-02T07:00:00Z',
    });
    expect(await breaks.setShiftBreak(request(), periodId, shiftId, { breakMinutes: 120 })).toEqual({ error: 'invalid_request' });
    expect(await breaks.setShiftBreak(request(), periodId, shiftId, { breakMinutes: 7.5 })).toEqual({ error: 'invalid_request' });
    expect(await breaks.setShiftBreak(request(), periodId, shiftId, { breakMinutes: 15, extra: true })).toEqual({ error: 'invalid_request' });
    expect(await breaks.setShiftBreak(request(clocked), periodId, shiftId, { breakMinutes: 15 })).toEqual({ error: 'not_found' });
    expect(await breakOf(target, shiftId)).toBe(0);
    expect(await breaks.setShiftBreak(request(), periodId, shiftId, { breakMinutes: 15 })).toMatchObject({ breakMinutes: 15 });
  });

  it('orders a break edit behind erasure and refuses the changed holder without writing history', async () => {
    const subject = await seedTenant(client, schema, { rootDomain, subdomainPrefix: 'break-erase', employeeNames: ['Race Person'], owner: { sessions } });
    await grantModuleAccess(client, subject.businessId);
    const { periodId } = await seedPeriod(client, schema, subject.businessId, subject.locationId, { startDate: '2039-06-01', endDate: '2039-06-07', status: 'draft' });
    const shiftId = await seedShift(client, schema, subject.businessId, {
      periodId, locationId: subject.locationId, roleId: subject.roleId, employeeId: subject.employeeIds[0],
      startsAt: '2039-06-02T05:00:00Z', endsAt: '2039-06-02T13:00:00Z',
    });
    const gdpr = await import('../lib/gdpr/requests');
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let ready!: (pid: number) => void;
    const prepared = new Promise<number>(resolve => { ready = resolve; });
    const erasure = client.withTenantContext(subject.businessId, async tx => {
      const { rows } = await tx.execute(sql`select pg_backend_pid() as pid`);
      await gdpr.anonymiseEmployee(tx, subject.businessId, subject.employeeIds[0]);
      ready(Number(rows[0].pid));
      await hold;
    });
    const pid = await Promise.race([prepared, erasure.then(() => { throw new Error('erasure did not hold'); })]);
    let edit: ReturnType<typeof breaks.setShiftBreak> | undefined;
    try {
      edit = breaks.setShiftBreak(request(subject), periodId, shiftId, { breakMinutes: 30 });
      await vi.waitFor(async () => {
        const { rows } = await client.pool.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid]);
        expect(rows.length).toBeGreaterThan(0);
      }, { timeout: 5_000, interval: 20 });
    } finally {
      release();
      await erasure;
    }
    expect(await edit).toEqual({ error: 'changed' });
    expect(await breakOf(subject, shiftId)).toBe(0);
    const { rows } = await client.withTenantContext(subject.businessId, tx => tx.execute(sql`
      select id from scheduling.calendar_history where business_id=${subject.businessId}
        and exists (select 1 from jsonb_array_elements(steps) step
          where step->'before'->>'employeeId'=${subject.employeeIds[0]} or step->'after'->>'employeeId'=${subject.employeeIds[0]})
    `));
    expect(rows).toEqual([]);
  });

  it('keeps a break through a retime while it fits, and drops one that no longer does', async () => {
    const { periodId } = await seedPeriod(client, schema, target.businessId, target.locationId, { startDate: '2026-09-01', endDate: '2026-09-30', status: 'draft' });
    const shiftId = await seedShift(client, schema, target.businessId, {
      periodId, locationId: target.locationId, roleId: target.roleId, startsAt: '2026-09-02T05:00:00Z', endsAt: '2026-09-02T13:00:00Z', breakMinutes: 45,
    });
    const retime = (startsAt: string, endsAt: string) => draft.retimeShift(request(), periodId, shiftId, { startsAt, endsAt });
    // Five hours: the rule would plan none, but a retime keeps the shift's own.
    // The answer carries the break as saved, which the open shift panel shows .
    expect(await retime('2026-09-02T05:00:00Z', '2026-09-02T10:00:00Z')).toMatchObject({ shift: { id: shiftId, breakMinutes: 45 } });
    expect(await breakOf(target, shiftId)).toBe(45);
    // Thirty minutes: a 45-minute break no longer fits, so the shift plans none.
    expect(await retime('2026-09-02T05:00:00Z', '2026-09-02T05:30:00Z')).toMatchObject({ shift: { id: shiftId, breakMinutes: 0 } });
    expect(await breakOf(target, shiftId)).toBe(0);
  });

  it('leaves the break unpaid in payroll on the schedule source and in the labour cost', async () => {
    const ann = target.employeeIds[0];
    const { periodId } = await seedPeriod(client, schema, target.businessId, target.locationId, { startDate: '2026-03-01', endDate: '2026-03-31', status: 'published' });
    const common = { periodId, locationId: target.locationId, roleId: target.roleId, employeeId: ann };
    // Tallinn is UTC+2 in early March: 08:00–16:00 with 30 minutes, and
    // 20:00–04:00 with an hour, counted at 23:30–00:30 in the middle of the shift.
    await seedShift(client, schema, target.businessId, { ...common, startsAt: '2026-03-10T06:00:00Z', endsAt: '2026-03-10T14:00:00Z', breakMinutes: 30 });
    await seedShift(client, schema, target.businessId, { ...common, startsAt: '2026-03-11T18:00:00Z', endsAt: '2026-03-12T02:00:00Z', breakMinutes: 60 });

    // 450 + 420 minutes, 300 of them in the night (22:00–23:30, 00:30–04:00):
    // 14.5 h at 10.00 and the night's 25 % on 5 h.
    const expected = { totalMinutes: 870, nightMinutes: 300, grossCents: 14_500 + 1_250 };
    const cost = await labour.getLabourCost(request(), periodId);
    if (!('cost' in cost)) throw new Error(`labour cost failed: ${cost.error}`);
    expect(cost.cost.rows.map((r) => ({ totalMinutes: r.totalMinutes, nightMinutes: r.nightMinutes, grossCents: r.pay?.grossCents }))).toEqual([expected]);

    const exported = await payroll.getPayrollExport(request(), { periodId });
    if ('error' in exported) throw new Error(`payroll failed: ${exported.error}`);
    expect(exported.source).toBe('schedule');
    expect(exported.rows.map((r) => ({ totalMinutes: r.totalMinutes, nightMinutes: r.nightMinutes, grossCents: r.pay?.grossCents }))).toEqual([expected]);
  });

  it('pays clock-ins as clocked: there a break is a clock-out', async () => {
    const cai = clocked.employeeIds[0];
    const { periodId } = await seedPeriod(client, schema, clocked.businessId, clocked.locationId, { startDate: '2026-03-01', endDate: '2026-03-31', status: 'published' });
    await seedShift(client, schema, clocked.businessId, {
      periodId, locationId: clocked.locationId, roleId: clocked.roleId, employeeId: cai,
      startsAt: '2026-03-10T06:00:00Z', endsAt: '2026-03-10T14:00:00Z', breakMinutes: 30,
    });
    await client.withTenantContext(clocked.businessId, async (tx) => {
      await tx.execute(sql`insert into public.paid_hours_source (business_id, location_id, effective_from, source) values (${clocked.businessId}, ${clocked.locationId}, DATE '0001-01-01', 'clock-ins')`);
      // The whole planned shift on the clock: nothing is taken off it.
      await tx.insert(schema.timeEntry).values({
        businessId: clocked.businessId, employeeId: cai, locationId: clocked.locationId,
        kind: 'unscheduled', status: 'closed',
        clockedInAt: new Date('2026-03-10T06:00:00Z'), clockedOutAt: new Date('2026-03-10T14:00:00Z'),
      });
    });
    const exported = await payroll.getPayrollExport(request(clocked), { periodId });
    if ('error' in exported) throw new Error(`payroll failed: ${exported.error}`);
    expect(exported.source).toBe('attendance');
    expect(exported.rows.map((r) => r.totalMinutes)).toEqual([480]);
  });

  it('names a long shift without § 47\'s break in the compliance report, as a warning', async () => {
    const ann = target.employeeIds[0];
    const { periodId } = await seedPeriod(client, schema, target.businessId, target.locationId, { startDate: '2026-08-01', endDate: '2026-08-31', status: 'draft' });
    const common = { periodId, locationId: target.locationId, roleId: target.roleId, employeeId: ann };
    const bare = await seedShift(client, schema, target.businessId, { ...common, startsAt: '2026-08-04T05:00:00Z', endsAt: '2026-08-04T13:00:00Z' });
    await seedShift(client, schema, target.businessId, { ...common, startsAt: '2026-08-06T05:00:00Z', endsAt: '2026-08-06T13:00:00Z', breakMinutes: 30 });
    const result = await compliance.getCompliance(request(), periodId);
    if (!('compliance' in result)) throw new Error(`compliance failed: ${result.error}`);
    const { report } = result.compliance;
    expect(report.checked).toContain('breaks');
    expect(report.notChecked).not.toContain('breaks');
    expect(report.findings).toEqual([expect.objectContaining({
      employeeId: ann, rule: 'breaks', section: '§ 47', severity: 'warning', from: '2026-08-04', to: '2026-08-04', shiftIds: [bare],
      detail: expect.objectContaining({ kind: 'breaks', shifts: 1, shortestMinutes: 0, requiredMinutes: 30 }),
    })]);
    // Working hours: 8 h and 7.5 h.
    expect(report.totals).toEqual([expect.objectContaining({ employeeId: ann, periodHours: 15.5 })]);
  });
});
