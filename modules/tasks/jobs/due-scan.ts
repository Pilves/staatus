import { asc, sql } from 'drizzle-orm';
import { db, pool, withTenantContext } from '@/db/client';
import { business } from '@/db/schema';
import { leftBy } from '@/lib/people/left';
import { moduleAvailable } from '@/lib/modules/availability';
import { notifyUsers } from '@/lib/notifications/enqueue';
import { eventText } from '../server/notify';
import { shiftsOn } from '../server/shifts';

// The due digest (§3d.5): at most once per person per local day, their open
// tasks due today and the shared tasks of their shift, at the start of their
// first published shift that day or at 07:00 local without one. An interval
// scan beside the shift reminders; `tasks.due_digest` is the claim, so a rerun
// or a second worker never sends it twice, and a scan that missed the moment
// sends it later that day rather than never.

const SCAN_INTERVAL_MS = 5 * 60 * 1000;

type Person = { id: string; user_id: string; own: number };

/**
 * One tenant, one transaction. Skipped without Tasks access (§3d.3 "Module
 * access"). Only people with a linked login who are not erased and have not
 * left are considered; a project that is archived counts for nobody.
 */
export async function scanDueDigests(businessId: string, now = new Date()): Promise<number> {
  if (!moduleAvailable('tasks')) return 0;
  return withTenantContext(businessId, async (tx) => {
    const at = sql`${now.toISOString()}::timestamptz`;
    const { rows: [clock] } = await tx.execute(sql`
      select time_zone,
        to_char((${at} at time zone time_zone)::date, 'YYYY-MM-DD') as today,
        extract(epoch from (((${at} at time zone time_zone)::date + time '07:00') at time zone time_zone)) as morning
      from public.business where id = ${businessId}`);
    const { time_zone: timeZone, today, morning } = clock as { time_zone: string; today: string; morning: string };

    const { rows } = await tx.execute(sql`
      select e.id, e.user_id, (
          select count(*)::int from tasks.task t join tasks.project p on p.id = t.project_id and p.business_id = t.business_id
          where t.business_id = e.business_id and t.assignee_employee_id = e.id and t.due_on = ${today}::date
            and t.completed_at is null and p.archived_at is null) as own
      from public.employee e
      where e.business_id = ${businessId} and e.user_id is not null and e.erased_at is null and not ${leftBy('e', at)}
        and not exists (select 1 from tasks.due_digest d
          where d.business_id = e.business_id and d.employee_id = e.id and d.local_date = ${today}::date)
      order by e.id`);
    const people = rows as Person[];
    if (people.length === 0) return 0;

    // Unassigned open tasks due today by location: shared with whoever works there today.
    const { rows: sharedRows } = await tx.execute(sql`
      select p.location_id, count(*)::int as count
      from tasks.task t join tasks.project p on p.id = t.project_id and p.business_id = t.business_id
      where t.business_id = ${businessId} and t.assignee_employee_id is null and t.due_on = ${today}::date
        and t.completed_at is null and p.archived_at is null and p.location_id is not null
      group by p.location_id`);
    const shared = new Map((sharedRows as { location_id: string; count: number }[]).map((row) => [row.location_id, row.count]));
    const shifts = await shiftsOn(tx, businessId, timeZone, { from: today, to: today }) ?? [];

    let sent = 0;
    for (const person of people) {
      const mine = shifts.filter((shift) => shift.employeeId === person.id);
      const moment = mine.length > 0 ? Math.min(...mine.map((shift) => Date.parse(shift.startsAt))) : Number(morning) * 1000;
      if (now.getTime() < moment) continue;
      const count = person.own + [...new Set(mine.map((shift) => shift.locationId))]
        .reduce((sum, locationId) => sum + (shared.get(locationId) ?? 0), 0);
      if (count === 0) continue;
      // Share-locked and rechecked, as an assignment does (ADR 0026): an erasure,
      // which takes the row `for update`, orders before this claim and is seen.
      const { rows: still } = await tx.execute(sql`
        select 1 from public.employee e
        where e.business_id = ${businessId} and e.id = ${person.id} and e.user_id = ${person.user_id} and e.erased_at is null
        for share`);
      if (still.length === 0) continue;
      const { rows: won } = await tx.execute(sql`
        insert into tasks.due_digest (business_id, employee_id, local_date)
        values (${businessId}, ${person.id}, ${today}::date)
        on conflict (employee_id, local_date) do nothing
        returning id`);
      if (won.length === 0) continue;
      await notifyUsers(tx, {
        businessId, event: 'task_due', payload: { date: today, count }, userIds: [person.user_id],
        text: (locale) => eventText(locale, 'task_due', { count }),
      });
      sent += 1;
    }
    return sent;
  });
}

/**
 * Every tenant. `business` is the tenant root without RLS, so the ids are read
 * there and each scan enters its own tenant context. One stderr line per
 * tenant that fails, so one broken tenant does not stop the rest.
 */
export async function runDueDigestScan(now = new Date()): Promise<number> {
  if (!moduleAvailable('tasks')) return 0;
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));
  let sent = 0;
  for (const { id } of businesses) {
    if (pool.ending) break;
    try {
      sent += await scanDueDigests(id, now);
    } catch {
      if (pool.ending) break;
      process.stderr.write(`task_due_scan_failed business=${id}\n`);
    }
  }
  return sent;
}

/** Once at start (a redeploy must not miss a tick) and then every five minutes; unref'd so shutdown never waits on it. */
export function startDueDigestScans(): void {
  if (!moduleAvailable('tasks')) return;
  const scan = () => void runDueDigestScan().catch(() => process.stderr.write('task_due_scan_failed\n'));
  scan();
  setInterval(scan, SCAN_INTERVAL_MS).unref();
}
