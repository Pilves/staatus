import { syncPrivateCalendar } from '@/modules/scheduling/server/calendar/private-calendar';
import { requireModuleAccess } from '@/lib/modules/access';
import { calendarTokenResolver, PROVISION_QUEUE } from '@/modules/scheduling/server/calendar/connection';
import type { PgBoss } from 'pg-boss';
import { leftAt, leftBy } from '@/lib/people/left';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { deleteAclReader, insertAclReader } from '../calendar/acl';
import { isCalendarConfigured } from '../calendar/auth';
import { enqueueJob, type TenantTransaction } from './enqueue';

export const CALENDAR_ACCESS_QUEUE = 'scheduling-calendar-access';

/**
 * Reader access on the team calendars for an employee in "whole team" mode
 * (the project documentation §3.5), granted and revoked here and never
 * in the request.
 *
 * The job carries ids, plus — only when a grant may already exist — the
 * address and calendars it was made for. The handler reads the employee's
 * current state and grants that; it revokes the old grants except any the
 * current state still wants. So one handler serves a mode switch, a changed
 * address, a changed set of locations and an erasure, and two jobs for the
 * same person agree whichever runs last.
 */
export const calendarAccessJobSchema = z.object({
  businessId: z.string().uuid(),
  employeeId: z.string().uuid(),
  revoke: z.object({
    email: z.string().min(1).max(320),
    calendarIds: z.array(z.string().min(1)).min(1).max(100),
  }).strict().optional(),
}).strict();
export type CalendarAccessJob = z.infer<typeof calendarAccessJobSchema>;

type Access = { mode: 'off' | 'own' | 'team'; email: string | null; calendarIds: string[]; ownerAccount: string | null; managedIds: string[]; hasLeft: boolean };

async function readAccess(tx: TenantTransaction, businessId: string, employeeId: string): Promise<Access | null> {
  const { rows } = await tx.execute(sql`
    select e.calendar_mode, e.gcal_email, ${leftBy('e', sql`now()`)} as has_left,
      coalesce(array_agg(distinct l.gcal_calendar_id) filter (where l.gcal_calendar_id is not null), '{}') as calendar_ids,
      (select lower(c.google_email) from scheduling.google_calendar_connection c where c.business_id = e.business_id) as owner_account,
      array(select g.calendar_id from scheduling.google_calendar_location g
        where g.business_id = e.business_id and g.calendar_id is not null) as managed_ids
    from public.employee e
    left join public.employee_location el on el.employee_id = e.id and el.business_id = e.business_id
    left join public.location l on l.id = el.location_id and l.business_id = el.business_id
    where e.id = ${employeeId} and e.business_id = ${businessId}
    group by e.id
  `);
  const row = rows[0];
  if (!row) return null;
  return {
    hasLeft: row.has_left === true,
    mode: String(row.calendar_mode) as Access['mode'],
    email: row.gcal_email === null ? null : String(row.gcal_email),
    calendarIds: (row.calendar_ids as string[]).map(String),
    ownerAccount: row.owner_account === null ? null : String(row.owner_account),
    managedIds: (row.managed_ids as string[]).map(String),
  };
}

/**
 * The connected Google account owns every calendar it created; asking Google to
 * make that owner a reader of its own calendar is refused, and the job would
 * fail on every retry. The owner already sees the calendar, so there is nothing
 * to grant or revoke.
 */
const ownsCalendar = (access: Access | null, calendarId: string, email: string) =>
  access?.ownerAccount !== null && access?.ownerAccount === email.toLowerCase() && access.managedIds.includes(calendarId);

/** The grants a state stands for: none unless it is `team` with an address. */
const grantsOf = (access: Access | null) => (access?.mode === 'team' && !access.hasLeft && access.email
  ? access.calendarIds.map((calendarId) => ({ calendarId, email: access.email! })).filter((g) => !ownsCalendar(access, g.calendarId, g.email))
  : []);

/**
 * Call inside the transaction that changes the employee's mode, address or
 * locations, BEFORE the write: what it reads is what may be granted now, and
 * the job revokes it once the write has committed. Without `grant` it
 * enqueues only when a grant may exist — a location change for someone not
 * in team mode touches nothing on Google.
 */
export async function enqueueCalendarAccess(
  tx: TenantTransaction,
  businessId: string,
  employeeId: string,
  grant = false,
  delaySeconds = 0,
  captureRevocations = true,
): Promise<void> {
  const granted = captureRevocations ? grantsOf(await readAccess(tx, businessId, employeeId)) : [];
  const personal = await tx.execute(sql`select 1 from public.employee e where e.business_id=${businessId} and e.id=${employeeId}
    and (e.calendar_mode='own' or exists(select 1 from scheduling.google_calendar_employee g where g.business_id=e.business_id and g.employee_id=e.id))`);
  if (granted.length === 0 && !grant && !personal.rows.length) return;
  try {
    const payload = calendarAccessJobSchema.parse({
      businessId,
      employeeId,
      ...(granted.length > 0
        ? { revoke: { email: granted[0].email, calendarIds: granted.map((g) => g.calendarId) } }
        : {}),
    });
    await enqueueJob(tx, CALENDAR_ACCESS_QUEUE, payload, delaySeconds);
  } catch {
    throw new Error('calendar_access_queue_unavailable');
  }
}

/** Reschedule departures when the business changes its local time zone. */
export async function rescheduleCalendarDepartures(tx: TenantTransaction, businessId: string): Promise<void> {
  const departures = await tx.execute<{ id: string; seconds: string }>(sql`
    select e.id, greatest(0, ceil(extract(epoch from ${leftAt('e')} - now()))) as seconds
    from public.employee e where e.business_id=${businessId} and e.left_on is not null and e.erased_at is null`);
  for (const row of departures.rows) {
    await enqueueCalendarAccess(tx, businessId, row.id, true);
    if (Number(row.seconds) > 0) await enqueueCalendarAccess(tx, businessId, row.id, true, Number(row.seconds), false);
  }
}

/**
 * Handler body. Every failure is a fixed code (ADR 0011); a throw is what
 * makes pg-boss retry with the queue's backoff, and both calls are idempotent.
 */
export async function runCalendarAccessJob(job: CalendarAccessJob): Promise<void> {
  // A deployment with no service account is not a failure to retry.
  if (!isCalendarConfigured()) return;

  const current = await withTenantContext(job.businessId, (tx) => readAccess(tx, job.businessId, job.employeeId));
  const grants = grantsOf(current);
  const key = (g: { calendarId: string; email: string }) => `${g.calendarId}\u0000${g.email}`;
  const wanted = new Set(grants.map(key));
  const departureGrants = current?.hasLeft ? grantsOf({ ...current, hasLeft: false }) : [];
  const revokes = [...(job.revoke?.calendarIds ?? [])
    .map((calendarId) => ({ calendarId, email: job.revoke!.email })), ...departureGrants]
    .filter((r, index, all) => all.findIndex((item) => key(item) === key(r)) === index
      && !wanted.has(key(r)) && !ownsCalendar(current, r.calendarId, r.email));
  await syncPrivateCalendar(job.businessId, job.employeeId);
  if (grants.length === 0 && revokes.length === 0) return;

  const token = calendarTokenResolver(job.businessId, true);
  // Google's status per failure, never an address: enough to tell a refusal from an outage.
  const failures: string[] = [];
  const fail = (error: unknown) => { failures.push(error instanceof Error ? error.message : 'unknown'); };
  for (const r of revokes) await token(r.calendarId).then((accessToken) => deleteAclReader(accessToken, r.calendarId, r.email)).catch(fail);
  for (const g of grants) await token(g.calendarId).then((accessToken) => insertAclReader(accessToken, g.calendarId, g.email)).catch(fail);
  // pg-boss keeps the message in the failed job's output, where an operator reads it.
  if (failures.length > 0) throw new Error(`calendar_access_failed: ${failures.join(',')}`);
}

/**
 * One job. A revoke carries an address — for an erasure, the one the erasure
 * just wiped — in `pgboss.job`, outside the tenant policy; once it has run
 * nothing needs it, so the row is deleted instead of kept for
 * `deleteAfterSeconds`. Silent on success, like every consumer.
 */
export async function handleCalendarAccessJob(
  boss: Pick<PgBoss, 'deleteJob'>,
  job: { id: string; data: unknown },
): Promise<void> {
  const payload = calendarAccessJobSchema.safeParse(job.data);
  if (!payload.success) {
    process.stderr.write(`${CALENDAR_ACCESS_QUEUE} invalid_payload\n`);
    return;
  }
  await runCalendarAccessJob(payload.data);
  if (payload.data.revoke) await boss.deleteJob(CALENDAR_ACCESS_QUEUE, job.id);
}

export async function registerCalendarAccessHandler(boss: PgBoss): Promise<void> {
  await boss.work(CALENDAR_ACCESS_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
    for (const job of jobs) await handleCalendarAccessJob(boss, job);
  });
}

/** Shared location lifecycle hook: configured tenants also get calendars for later locations. */
export async function enqueueNewLocationCalendar(tx: TenantTransaction, businessId: string, locationId: string) {
  if (requireModuleAccess('scheduling')) return;
  const inserted = await tx.execute(sql`insert into scheduling.google_calendar_location (business_id,location_id)
    select c.business_id,l.id from scheduling.google_calendar_connection c join public.location l on l.business_id=c.business_id
    where c.business_id=${businessId} and c.status='connected' and l.id=${locationId} and l.gcal_calendar_id is null
    on conflict do nothing returning location_id`);
  if (inserted.rows.length) await enqueueJob(tx, PROVISION_QUEUE, { businessId, locationId });
}
export async function isManagedCalendarLocation(tx: TenantTransaction, businessId: string, locationId: string) {
  return (await tx.execute(sql`select 1 from scheduling.google_calendar_location where business_id=${businessId} and location_id=${locationId}`)).rows.length > 0;
}
