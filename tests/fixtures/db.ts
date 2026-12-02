import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';

/**
 * Seeding helpers shared by the database-backed test suites .
 *
 * `client`/`schema` are always passed in rather than imported here: every
 * suite dynamically imports `db/client` inside `beforeAll`, after
 * `vi.stubEnv('DATABASE_URL', ...)` and `vi.resetModules`, because the
 * module constructs its `Pool` at import time. A static import in this file
 * would resolve `db/client` before that stubbing runs.
 */
type DbClient = typeof import('../../db/client');
type DbSchema = typeof import('../../db/schema');
type Sessions = typeof import('../../lib/auth/session');

export type TenantSeed = {
  businessId: string;
  subdomain: string;
  host: string;
  locationId: string;
  roleId: string;
  employeeIds: string[];
  ownerId: string | null;
  ownerToken: string | null;
  managerId: string | null;
  managerToken: string | null;
};

/**
 * One business with a location and a role, plus whichever of an owner, a
 * manager and employees the caller asks for.
 *
 * `employees` seeds N anonymous employees ("Emp1 Test", "Emp2 Test", ...) in
 * one set-based insert via `unnest` — the generator's scale case seeds 50 of
 * them, and a statement per employee would be 150 sequential round trips
 * before the part being measured. `employeeNames` seeds a short named list
 * instead (one insert per employee; fine for the handful every other suite
 * needs) and takes precedence when given.
 */
export async function seedTenant(
  client: DbClient,
  schema: DbSchema,
  opts: {
    rootDomain: string;
    /** The business's IANA zone; the column default when left out. */
    timeZone?: string;
    businessName?: string;
    subdomainPrefix?: string;
    locationName?: string;
    accountingPeriodWeeks?: number;
    roleName?: string;
    employees?: number;
    employeeNames?: string[];
    employeeMaxWeeklyHours?: number | null;
    /** The business's break rule (ADR 0059); none when left out. */
    breakRule?: { minutes: number; afterMinutes: number };
    owner?: { sessions: Sessions };
    manager?: { sessions: Sessions };
  },
): Promise<TenantSeed> {
  const {
    rootDomain,
    businessName = 'Test business',
    subdomainPrefix = 'test',
    locationName = 'Main',
    accountingPeriodWeeks = 4,
    roleName = 'Barista',
    employees = 0,
    employeeNames,
    employeeMaxWeeklyHours = null,
    owner,
    manager,
  } = opts;

  const businessId = randomUUID();
  const locationId = randomUUID();
  const roleId = randomUUID();
  const subdomain = `${subdomainPrefix}-${randomUUID().slice(0, 12)}`;

  // No break rule  unless a test asks for one: a shift a test plans
  // through the app then pays its whole length, as the assertions name it.
  await client.db.execute(sql`
    insert into public.business (id, name, subdomain, jurisdiction, default_break_minutes, break_after_minutes)
    values (${businessId}, ${businessName}, ${subdomain}, 'ET', ${opts.breakRule?.minutes ?? 0}, ${opts.breakRule?.afterMinutes ?? 360})
  `);
  if (opts.timeZone) {
    await client.db.execute(sql`update public.business set time_zone = ${opts.timeZone} where id = ${businessId}`);
  }

  const ownerId = owner ? randomUUID() : null;
  const managerId = manager ? randomUUID() : null;
  const users: { id: string; email: string }[] = [];
  if (ownerId) users.push({ id: ownerId, email: `owner-${ownerId}@example.invalid` });
  if (managerId) users.push({ id: managerId, email: `manager-${managerId}@example.invalid` });
  if (users.length > 0) {
    await client.db.insert(schema.user).values(users);
  }

  let employeeIds: string[] = [];

  await client.withTenantContext(businessId, async (tx) => {
    const memberships: { businessId: string; userId: string; role: 'owner' | 'location_manager' }[] = [];
    if (ownerId) memberships.push({ businessId, userId: ownerId, role: 'owner' });
    if (managerId) memberships.push({ businessId, userId: managerId, role: 'location_manager' });
    if (memberships.length > 0) {
      await tx.insert(schema.membership).values(memberships);
    }

    await tx.execute(sql`
      insert into public.location (id, business_id, name, accounting_period_weeks)
      values (${locationId}, ${businessId}, ${locationName}, ${accountingPeriodWeeks})
    `);
    await tx.execute(sql`
      insert into public.role (id, business_id, name) values (${roleId}, ${businessId}, ${roleName})
    `);

    if (employeeNames) {
      for (const fullName of employeeNames) {
        const [firstName, ...rest] = fullName.split(' ');
        const lastName = rest.join(' ') || 'Test';
        const id = randomUUID();
        employeeIds.push(id);
        await tx.execute(sql`
          insert into public.employee (id, business_id, first_name, last_name)
          values (${id}, ${businessId}, ${firstName}, ${lastName})
        `);
        await tx.execute(sql`
          insert into public.employee_location (business_id, employee_id, location_id)
          values (${businessId}, ${id}, ${locationId})
        `);
        await tx.execute(sql`
          insert into public.employee_role (business_id, employee_id, role_id)
          values (${businessId}, ${id}, ${roleId})
        `);
      }
    } else if (employees > 0) {
      const ids = Array.from({ length: employees }, () => randomUUID());
      employeeIds = ids;
      await tx.execute(sql`
        insert into public.employee (id, business_id, first_name, last_name, max_weekly_hours)
        select t.id, ${businessId}, 'Emp' || t.ord, 'Test', ${employeeMaxWeeklyHours}
        from unnest(${sql.param(ids)}::uuid[]) with ordinality as t(id, ord)
      `);
      await tx.execute(sql`
        insert into public.employee_location (business_id, employee_id, location_id)
        select ${businessId}, t.id, ${locationId} from unnest(${sql.param(ids)}::uuid[]) as t(id)
      `);
      await tx.execute(sql`
        insert into public.employee_role (business_id, employee_id, role_id)
        select ${businessId}, t.id, ${roleId} from unnest(${sql.param(ids)}::uuid[]) as t(id)
      `);
    }
  });

  return {
    businessId,
    subdomain,
    host: `${subdomain}.${rootDomain}`,
    locationId,
    roleId,
    employeeIds,
    ownerId,
    ownerToken: ownerId && owner ? (await owner.sessions.createSession(ownerId)).token : null,
    managerId,
    managerToken: managerId && manager ? (await manager.sessions.createSession(managerId)).token : null,
  };
}

export type SeededEmployee = { id: string; businessId: string; email: string | null };

/** One employee, optionally linked to a location, a login and a membership. */
export async function seedEmployee(
  client: DbClient,
  schema: DbSchema,
  businessId: string,
  opts: {
    id?: string;
    firstName?: string;
    lastName?: string;
    email?: string | null;
    userId?: string | null;
    locationId?: string | null;
    minWeeklyHours?: number | null;
    maxWeeklyHours?: number | null;
    linkMembership?: boolean;
  } = {},
): Promise<SeededEmployee> {
  const {
    id = randomUUID(),
    firstName = 'Test',
    lastName = 'Worker',
    email: emailOpt,
    userId = null,
    locationId = null,
    minWeeklyHours = null,
    maxWeeklyHours = null,
    linkMembership = false,
  } = opts;
  const email = emailOpt === undefined ? `worker-${randomUUID()}@example.invalid` : emailOpt;

  await client.withTenantContext(businessId, async (tx) => {
    await tx.execute(sql`
      insert into public.employee
        (id, business_id, first_name, last_name, email, user_id, min_weekly_hours, max_weekly_hours)
      values (${id}, ${businessId}, ${firstName}, ${lastName}, ${email}, ${userId}, ${minWeeklyHours}, ${maxWeeklyHours})
    `);
    if (locationId) {
      await tx.execute(sql`
        insert into public.employee_location (business_id, employee_id, location_id)
        values (${businessId}, ${id}, ${locationId})
      `);
    }
    if (linkMembership && userId) {
      await tx.insert(schema.membership).values({ businessId, userId, role: 'employee' }).onConflictDoNothing();
    }
  });

  return { id, businessId, email };
}

export type SeededPeriod = { periodId: string; startDate: string; endDate: string };

/** One `schedule_period` row. Replaces every file's own `seedPeriod`/`createPeriod`. */
export async function seedPeriod(
  client: DbClient,
  schema: DbSchema,
  businessId: string,
  locationId: string,
  opts: {
    id?: string;
    startDate: string;
    endDate: string;
    status: 'idle' | 'draft' | 'published' | 'superseded';
    version?: number;
    previousVersionId?: string | null;
  },
): Promise<SeededPeriod> {
  const { id = randomUUID(), startDate, endDate, status, version = 1, previousVersionId = null } = opts;
  await client.withTenantContext(businessId, (tx) =>
    tx.insert(schema.schedulePeriod).values({
      id, businessId, locationId, startDate, endDate, status, version, previousVersionId,
    }));
  return { periodId: id, startDate, endDate };
}

/** One `scheduling.shift` row (and, with `employeeId`, its assignment). */
export async function seedShift(
  client: DbClient,
  schema: DbSchema,
  businessId: string,
  opts: {
    id?: string;
    periodId: string;
    locationId: string;
    roleId: string;
    startsAt: string;
    endsAt: string;
    employeeId?: string | null;
    isManualOverride?: boolean;
    breakMinutes?: number;
    /** A copy of another version's shift shares its lineage; absent draws a new one. */
    lineageId?: string;
  },
): Promise<string> {
  const {
    id = randomUUID(), periodId, locationId, roleId, startsAt, endsAt,
    employeeId = null, isManualOverride = false, breakMinutes = 0, lineageId = randomUUID(),
  } = opts;
  await client.withTenantContext(businessId, async (tx) => {
    await tx.execute(sql`
      insert into scheduling.shift
        (id, business_id, period_id, location_id, role_id, time_range, is_manual_override, break_minutes, lineage_id)
      values (
        ${id}, ${businessId}, ${periodId}, ${locationId}, ${roleId},
        tstzrange(${startsAt}::timestamptz, ${endsAt}::timestamptz, '[)'), ${isManualOverride}, ${breakMinutes}, ${lineageId}
      )
    `);
    if (employeeId) {
      await tx.insert(schema.shiftAssignment).values({ businessId, shiftId: id, employeeId });
    }
  });
  return id;
}

/**
 * A shift written from a local wall-clock date and hour, converted `at time
 * zone` in Postgres rather than computed in JS — for the generator suites
 * that specifically exercise DST-boundary behaviour, where JS-side instant
 * math would defeat the point of the test.
 */
export async function createLocalShift(
  client: DbClient,
  businessId: string,
  opts: {
    id?: string;
    periodId: string;
    locationId: string;
    roleId: string;
    timeZone: string;
    date: string;
    fromHour: number;
    toHour: number;
    employeeId?: string | null;
    isManualOverride?: boolean;
  },
): Promise<string> {
  const {
    id = randomUUID(), periodId, locationId, roleId, timeZone, date, fromHour, toHour,
    employeeId = null, isManualOverride = false,
  } = opts;
  await client.withTenantContext(businessId, async (tx) => {
    await tx.execute(sql`
      insert into scheduling.shift
        (id, business_id, period_id, location_id, role_id, time_range, is_manual_override)
      values (
        ${id}, ${businessId}, ${periodId}, ${locationId}, ${roleId},
        tstzrange(
          (${date} || ' ' || lpad(${fromHour}::text, 2, '0') || ':00')::timestamp at time zone ${timeZone},
          (${date} || ' ' || lpad(${toHour}::text, 2, '0') || ':00')::timestamp at time zone ${timeZone},
          '[)'
        ),
        ${isManualOverride}
      )
    `);
    if (employeeId !== null) {
      await tx.execute(sql`
        insert into scheduling.shift_assignment (business_id, shift_id, employee_id)
        values (${businessId}, ${id}, ${employeeId})
      `);
    }
  });
  return id;
}
