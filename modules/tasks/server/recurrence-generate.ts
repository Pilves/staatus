import { sql } from 'drizzle-orm';
import { task } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { assignable } from './assignees';
import { recordChanges } from './events';
import { sectionTaskIds, writeTaskOrder } from './order';

// The generation behind recurring tasks (§3d.3 "Recurrence"), shared by the
// five-minute scan (`jobs/recurrence-scan.ts`) and by the operations that make
// a recurrence active, so a new or resumed one shows its week at once. The
// worker imports this file: nothing here may reach `server-only` code.

/** Today and the six days after it. */
const HORIZON_DAYS = 7;

/** The tenant-local date of an instant in `business.time_zone`. */
export async function localDate(tx: Tx, businessId: string, at: Date): Promise<string> {
  const { rows } = await tx.execute(sql`
    select to_char((${at.toISOString()}::timestamptz at time zone time_zone)::date, 'YYYY-MM-DD') as today
    from public.business where id = ${businessId}`);
  return (rows[0] as { today: string }).today;
}

type Occurrence = {
  recurrence_id: string; occurs_on: string; section_id: string; title: string; notes: string | null;
  assignee_employee_id: string | null; due_time: string | null;
};

/**
 * Creates the missing tasks of a project's active recurrences (or of one) for
 * each date from `today` to six days ahead on their weekdays, and returns how
 * many it created. Dates before `today` are never filled in: a scan missed for
 * days resumes from today, not with tasks already overdue.
 *
 * The caller holds the project row `for update` (§3d.3 "Order") and has seen
 * it unarchived. That lock orders this against every other writer of the
 * project, a second scan and a recurrence edit included, so the candidates read
 * below (a new statement, so a snapshot taken after the lock) already exclude
 * what an earlier holder created; `on conflict do nothing` on
 * `unique (recurrence_id, occurs_on)` is the guarantee if anything ever does not
 * hold the lock. The date is the zone's date now, so a time-zone change only
 * moves the window; a date already created is never created twice.
 *
 * A generated task is an ordinary task: the recurrence's title, notes,
 * checklist and due time as they are now, and its assignee if still eligible on
 * that date (`assignable` as the system: placed at the location, not erased and
 * not left by then, §3d.3 "People who have left"); otherwise it is created
 * unassigned and the recurrence keeps them.
 * Its feed gets one `created` change by the system and no `assignee` change,
 * because the recurrence made the assignment once; an assignment event per day
 * would notify (`recordChanges`, §3d.5) for every generated date.
 */
export async function generateOccurrences(
  tx: Tx,
  businessId: string,
  project: { id: string; locationId: string | null },
  today: string,
  recurrenceId?: string,
): Promise<number> {
  // Recurrences exist only on location projects (§3d.2).
  if (project.locationId === null) return 0;
  // The recurrences copied below, share-locked in id order, as an erasure's
  // name scrub reaches recurrences before tasks (§3d.6): a scrub that changed
  // one first is waited for and its text is what gets copied; a later one waits
  // here and then finds these tasks to scrub.
  await tx.execute(sql`
    select id from tasks.recurrence
    where business_id = ${businessId} and project_id = ${project.id} and paused_at is null
      ${recurrenceId ? sql`and id = ${recurrenceId}` : sql``}
    order by id for share`);
  const { rows } = await tx.execute(sql`
    select r.id as recurrence_id, to_char(d.day, 'YYYY-MM-DD') as occurs_on, r.section_id, r.title, r.notes,
      r.assignee_employee_id, to_char(r.due_time, 'HH24:MI') as due_time
    from tasks.recurrence r
    cross join generate_series(0, ${HORIZON_DAYS - 1}) as k(offset_days)
    cross join lateral (select ${today}::date + k.offset_days as day) d
    where r.business_id = ${businessId} and r.project_id = ${project.id} and r.paused_at is null
      ${recurrenceId ? sql`and r.id = ${recurrenceId}` : sql``}
      and d.day >= r.starts_on and (r.ends_on is null or d.day <= r.ends_on)
      and extract(isodow from d.day)::smallint = any(r.weekdays)
      and not exists (
        select 1 from tasks.task t
        where t.business_id = r.business_id and t.recurrence_id = r.id and t.occurs_on = d.day)
    order by d.day, r.created_at, r.id`);
  const occurrences = rows as Occurrence[];
  if (occurrences.length === 0) return 0;

  const allowed = await assignable(tx, businessId, project, null,
    occurrences.map((row) => ({ employeeId: row.assignee_employee_id, dueOn: row.occurs_on })));

  // Appended to each section in date order, after what the section holds.
  const next = new Map<string, number>();
  for (const sectionId of new Set(occurrences.map((row) => row.section_id))) {
    next.set(sectionId, (await sectionTaskIds(tx, businessId, sectionId)).length);
  }
  const values = occurrences.map((row, i) => {
    const position = next.get(row.section_id)!;
    next.set(row.section_id, position + 1);
    return {
      businessId,
      projectId: project.id,
      sectionId: row.section_id,
      position,
      title: row.title,
      notes: row.notes,
      assigneeEmployeeId: allowed[i] ? row.assignee_employee_id : null,
      dueOn: row.occurs_on,
      dueTime: row.due_time,
      recurrenceId: row.recurrence_id,
      occursOn: row.occurs_on,
      createdByUserId: null,
    };
  });
  const created = await tx.insert(task).values(values)
    .onConflictDoNothing({ target: [task.recurrenceId, task.occursOn] })
    .returning({ id: task.id, sectionId: task.sectionId });
  if (created.length === 0) return 0;

  // A skipped row left a gap among the rows appended above, and only there.
  if (created.length < values.length) {
    for (const sectionId of new Set(created.map((row) => row.sectionId))) {
      await writeTaskOrder(tx, businessId, sectionId, await sectionTaskIds(tx, businessId, sectionId));
    }
  }

  const ids = created.map((row) => row.id);
  // The checklist as the recurrence holds it, item by item in order.
  await tx.execute(sql`
    insert into tasks.checklist_item (business_id, task_id, text, position)
    select t.business_id, t.id, item.value, item.ord - 1
    from tasks.task t
    join tasks.recurrence r on r.id = t.recurrence_id and r.business_id = t.business_id
    cross join lateral jsonb_array_elements_text(r.checklist) with ordinality as item(value, ord)
    where t.business_id = ${businessId} and t.id = any(${sql.param(ids)}::uuid[])`);
  await recordChanges(tx, businessId, null, ids.map((taskId) => ({ taskId, field: 'created' as const })));
  return created.length;
}

/**
 * An open task `t` whose holder `e` has left by its day (§3d.3 "People who have
 * left"): its due date, or today when undated or overdue (`greatest` skips a null).
 */
const heldByLeaver = (businessId: string, today: string) => sql`
  t.business_id = ${businessId} and t.completed_at is null
  and e.id = t.assignee_employee_id and e.business_id = t.business_id
  and e.left_on <= greatest(t.due_on, ${today}::date)`;

/**
 * The projects holding such a task. The scan locks them with its recurrence
 * projects, in one id order, because every write to a project's tasks takes its
 * row first (§3d.3 "Order"); archived ones too, as erasure unassigns there.
 */
export async function leaverProjects(tx: Tx, businessId: string, today: string): Promise<string[]> {
  const { rows } = await tx.execute(sql`
    select distinct t.project_id as id from tasks.task t, public.employee e
    where ${heldByLeaver(businessId, today)}`);
  return (rows as { id: string }[]).map((row) => row.id);
}

/**
 * The people a tenant's scan may assign or take off tasks, share-locked in one
 * statement in id order before it writes either, as a generation run locks its
 * pool (ADR 0026): the assignees of the active recurrences of `recurring`, and
 * everyone holding a task of `locked` they have left by its day. The caller
 * holds every project of both. Returns the latter: the only people
 * `unassignLeavers` may take off tasks.
 */
export async function lockScanPeople(tx: Tx, businessId: string, locked: string[], recurring: string[], today: string): Promise<string[]> {
  const { rows: leaving } = await tx.execute(sql`
    select distinct t.assignee_employee_id as id from tasks.task t, public.employee e
    where ${heldByLeaver(businessId, today)} and t.project_id = any(${sql.param(locked)}::uuid[])`);
  const { rows: assigning } = await tx.execute(sql`
    select distinct assignee_employee_id as id
    from tasks.recurrence
    where business_id = ${businessId} and project_id = any(${sql.param(recurring)}::uuid[])
      and paused_at is null and assignee_employee_id is not null`);
  const leavers = (leaving as { id: string }[]).map((row) => row.id);
  const people = [...new Set([...leavers, ...(assigning as { id: string }[]).map((row) => row.id)])].sort();
  if (people.length > 0) {
    await tx.execute(sql`
      select id from public.employee
      where business_id = ${businessId} and id = any(${sql.param(people)}::uuid[])
      order by id for share`);
  }
  return leavers;
}

/**
 * §3d.3 "People who have left": takes `leavers` off every open task of `locked`
 * whose day has reached their left date, each with a system change event; a
 * completed task keeps them. The caller holds those projects' rows and the
 * leavers' (`lockScanPeople`), so no other write changes these tasks meanwhile,
 * and the rule is read again here, after the locks: someone brought back in the
 * meantime keeps their tasks, and an erasure that committed first has already
 * unassigned theirs.
 */
export async function unassignLeavers(tx: Tx, businessId: string, today: string, locked: string[], leavers: string[]): Promise<number> {
  if (leavers.length === 0) return 0;
  const { rows } = await tx.execute(sql`
    update tasks.task t set assignee_employee_id = null, updated_at = now()
    from public.employee e
    where ${heldByLeaver(businessId, today)} and t.project_id = any(${sql.param(locked)}::uuid[])
      and t.assignee_employee_id = any(${sql.param(leavers)}::uuid[])
    returning t.id, e.id as employee_id`);
  const gone = rows as { id: string; employee_id: string }[];
  await recordChanges(tx, businessId, null, gone.map((row) => ({
    taskId: row.id, field: 'assignee' as const, before: row.employee_id, after: null,
  })));
  return gone.length;
}
