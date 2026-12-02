import { and, asc, eq, sql } from 'drizzle-orm';
import { db, pool, withTenantContext } from '@/db/client';
import { moduleAvailable } from '@/lib/modules/availability';
import { business, taskProject } from '@/db/schema';
import { generateOccurrences, leaverProjects, localDate, lockScanPeople, unassignLeavers } from '../server/recurrence-generate';

// The recurrence scan (§3d.3 "Recurrence"): every five minutes, business by
// business, each active recurrence gets its task for each date from today to
// six days ahead, and people who have left come off the open tasks of their
// days (§3d.3 "People who have left"). An interval scan like the shift
// reminders, not a queue: the work is a property of the tables at any moment,
// and a missed tick is made up by the next one.

const SCAN_INTERVAL_MS = 5 * 60 * 1000;

/**
 * One tenant, one transaction. Deployments without Tasks are skipped
 * (§3d.3 "Module access"). The projects it writes in, those of its active
 * recurrences and those holding a leaver's open task, are locked in id order,
 * the same order every concurrent scan takes, and each is re-read under its
 * lock, so an archive or a recurrence edit committed meanwhile is seen. Then
 * everyone the scan may assign or unassign is share-locked at once, in id
 * order, before either is written (`lockScanPeople`), so an erasure or a change
 * to someone's left date orders before or after the whole scan.
 */
export async function scanRecurrences(businessId: string, now = new Date()): Promise<number> {
  if (!moduleAvailable('tasks')) return 0;
  return withTenantContext(businessId, async (tx) => {
    const today = await localDate(tx, businessId, now);
    const { rows } = await tx.execute(sql`
      select distinct r.project_id as id
      from tasks.recurrence r
      where r.business_id = ${businessId} and r.paused_at is null
        and r.starts_on <= ${today}::date + 6 and (r.ends_on is null or r.ends_on >= ${today}::date)
      order by r.project_id`);
    const recurring = new Set((rows as { id: string }[]).map((row) => row.id));
    const locked: string[] = [];
    const projects: { id: string; locationId: string | null }[] = [];
    for (const id of [...new Set([...recurring, ...await leaverProjects(tx, businessId, today)])].sort()) {
      const [project] = await tx.select({ id: taskProject.id, locationId: taskProject.locationId, archivedAt: taskProject.archivedAt })
        .from(taskProject)
        .where(and(eq(taskProject.id, id), eq(taskProject.businessId, businessId)))
        .for('update');
      if (!project) continue;
      locked.push(project.id);
      // An archived project refuses writes until unarchived; the next scan after that fills its week.
      if (recurring.has(project.id) && !project.archivedAt) projects.push(project);
    }
    const leavers = await lockScanPeople(tx, businessId, locked, projects.map((project) => project.id), today);
    let created = 0;
    for (const project of projects) created += await generateOccurrences(tx, businessId, project, today);
    await unassignLeavers(tx, businessId, today, locked, leavers);
    return created;
  });
}

/**
 * Every tenant. `business` is the tenant root without RLS, so the ids are read
 * there and each scan enters its own tenant context. One stderr line per
 * tenant that fails, so one broken tenant does not stop the rest.
 */
export async function runRecurrenceScan(now = new Date()): Promise<number> {
  if (!moduleAvailable('tasks')) return 0;
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));
  let created = 0;
  for (const { id } of businesses) {
    if (pool.ending) break;
    try {
      created += await scanRecurrences(id, now);
    } catch {
      if (pool.ending) break;
      process.stderr.write(`task_recurrence_scan_failed business=${id}\n`);
    }
  }
  return created;
}

/** Once at start (a redeploy must not miss a tick) and then every five minutes; unref'd so shutdown never waits on it. */
export function startRecurrenceScans(): void {
  if (!moduleAvailable('tasks')) return;
  const scan = () => void runRecurrenceScan().catch(() => process.stderr.write('task_recurrence_scan_failed\n'));
  scan();
  setInterval(scan, SCAN_INTERVAL_MS).unref();
}
