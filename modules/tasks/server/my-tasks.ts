import { sql } from 'drizzle-orm';
import type { Tx } from '@/db/tx';
import type { EmployeeIdentity } from '@/lib/auth/employee-access';
import type { OwnerRequest } from '@/lib/auth/tenant-access';
import { checklistOf, doneInput, taskOfItem, writeItemDone } from './checklist';
import {
  employeeOperation, parse, pathId, projectOfTask, projectRow, Refusal, taskRows, tenantClock, type ProjectRow, type TaskRow,
} from './core';
import { insertComment, taskEvents } from './events';
import { shiftsOn, type ShiftOn } from './shifts';
import { commentInput, completeInput, writeCompleted } from './tasks';
import { loadMyTasks, type MyTaskView } from './views';

// The employee's own tasks and the shared tasks of their shift (§3d.3 "What
// employees do", "Shared shift tasks"; §3d.4 "Employee"): they open them,
// complete and reopen them, tick checklist items and comment; nothing else
// (`forbidden`).

/**
 * The task an employee may act on, its project locked for a write: their own,
 * or a shared task of their shift today. The one place employee access is
 * decided; a shared task is decided under the project lock, so it is still
 * unassigned when it is completed.
 */
async function myTask(tx: Tx, me: EmployeeIdentity, taskId: string, write: boolean) {
  const project = await projectRow(tx, me.businessId, await projectOfTask(tx, me.businessId, taskId), write);
  const [row] = await taskRows(tx, me.businessId, [taskId]);
  if (!row) throw new Refusal('not_found');
  if (row.assigneeEmployeeId !== me.employeeId && !(await sharedWithMe(tx, me, project, row))) throw new Refusal('forbidden');
  if (write && project.archivedAt) throw new Refusal('project_archived');
  return row;
}

/**
 * §3d.3 "Shared shift tasks": unassigned, due today, at a location where I have
 * a published shift today, in a project that is not archived (archived ones are
 * hidden from employees, as `sharedAt` hides them from the list).
 */
async function sharedWithMe(tx: Tx, me: EmployeeIdentity, project: ProjectRow, row: TaskRow) {
  if (row.assigneeEmployeeId !== null || project.locationId === null || project.archivedAt !== null) return false;
  const clock = await tenantClock(tx, me.businessId);
  if (row.dueOn !== clock.today) return false;
  const shifts = await shiftsOn(tx, me.businessId, clock.timeZone, { from: clock.today, to: clock.today },
    { employeeId: me.employeeId, locationIds: [project.locationId] });
  return (shifts?.length ?? 0) > 0;
}

/** The same rule as a list predicate, for the locations of my shifts today. */
function sharedAt(locationIds: string[], today: string) {
  if (locationIds.length === 0) return sql`false`;
  return sql`(t.assignee_employee_id is null and t.due_on = ${today}::date and p.archived_at is null
    and p.location_id = any(${sql.param(locationIds)}::uuid[]))`;
}

/**
 * `this_shift`: a task due today and not overdue that falls in `shift` (my first
 * shift today) — its due time inside the shift's window, both ends included,
 * an overnight shift's window running to midnight; or no due time while that
 * shift is on. Without a shift today, nothing is.
 */
function inShift(shift: ShiftOn | null, now: number) {
  return (t: MyTaskView) => shift !== null && (t.dueTime === null
    ? Date.parse(shift.startsAt) <= now && now < Date.parse(shift.endsAt)
    : t.dueTime >= shift.start && (shift.overnight || t.dueTime <= shift.end));
}

export type MyTaskGroups = {
  overdue: MyTaskView[];
  this_shift: MyTaskView[];
  later_today: MyTaskView[];
  upcoming: MyTaskView[];
  no_date: MyTaskView[];
};

/**
 * §3d.4 `listMyTasks`, in `business.time_zone`: my open tasks in the groups,
 * today's split into `this_shift` (`inShift`) and `later_today`; `shift`, my
 * first published shift today (null if none); `shared`, the open shared tasks of
 * my shifts today; and `completedToday`, my tasks and the shared ones I
 * completed today. Archived projects are hidden (§3d.3). Without Scheduling
 * access there is no shift, nothing shared and nothing in `this_shift`.
 */
export async function listMyTasks(request: OwnerRequest) {
  return employeeOperation(request, async (tx, me) => {
    const clock = await tenantClock(tx, me.businessId);
    const shifts = await shiftsOn(tx, me.businessId, clock.timeZone, { from: clock.today, to: clock.today },
      { employeeId: me.employeeId }) ?? [];
    const shift = shifts[0] ?? null;
    const shared = sharedAt([...new Set(shifts.map((s) => s.locationId))], clock.today);
    const mine = sql`t.assignee_employee_id = ${me.employeeId} and p.archived_at is null`;
    const open = await loadMyTasks(tx, me.businessId, clock, sql`${mine} and t.completed_at is null`,
      sql`t.due_on nulls last, t.due_time nulls last, p.name, s.position, t.position, t.id`);
    const today = open.filter((t) => !t.overdue && t.dueOn === clock.today);
    const onShift = inShift(shift, Date.now());
    const groups: MyTaskGroups = {
      overdue: open.filter((t) => t.overdue),
      this_shift: today.filter(onShift),
      later_today: today.filter((t) => !onShift(t)),
      upcoming: open.filter((t) => t.dueOn !== null && t.dueOn > clock.today),
      no_date: open.filter((t) => t.dueOn === null),
    };
    const completedToday = await loadMyTasks(tx, me.businessId, clock,
      sql`(${mine} or (${shared} and t.completed_by_user_id = ${me.userId}))
        and (t.completed_at at time zone ${clock.timeZone})::date = ${clock.today}::date`,
      sql`t.completed_at desc, t.id`);
    return {
      today: clock.today,
      timeZone: clock.timeZone,
      shift: shift && { locationId: shift.locationId, locationName: shift.locationName, start: shift.start, end: shift.end },
      groups,
      shared: await loadMyTasks(tx, me.businessId, clock, sql`${shared} and t.completed_at is null`,
        sql`t.due_time nulls last, p.name, s.position, t.position, t.id`),
      completedToday,
    };
  });
}

/** §3d.4 `getMyTask`: every field, the whole checklist and every comment (§3d.3), and the zone its times read in. */
export async function getMyTask(request: OwnerRequest, taskId: string) {
  return employeeOperation(request, async (tx, me) => {
    const row = await myTask(tx, me, pathId(taskId), false);
    const clock = await tenantClock(tx, me.businessId);
    const [task] = await loadMyTasks(tx, me.businessId, clock, sql`t.id = ${row.id}`, sql`t.id`);
    return {
      task,
      checklist: await checklistOf(tx, me.businessId, row.id),
      events: await taskEvents(tx, me.businessId, row.id),
      timeZone: clock.timeZone,
    };
  });
}

export async function setMyTaskCompleted(request: OwnerRequest, taskId: string, input: unknown) {
  return employeeOperation(request, async (tx, me) => {
    const { completed } = parse(completeInput, input);
    const row = await myTask(tx, me, pathId(taskId), true);
    await writeCompleted(tx, me.businessId, me.userId, row, completed);
    const clock = await tenantClock(tx, me.businessId);
    const [task] = await loadMyTasks(tx, me.businessId, clock, sql`t.id = ${row.id}`, sql`t.id`);
    return { task };
  }, true);
}

export async function setMyChecklistItemDone(request: OwnerRequest, itemId: string, input: unknown) {
  return employeeOperation(request, async (tx, me) => {
    const { done } = parse(doneInput, input);
    const id = pathId(itemId);
    const row = await myTask(tx, me, await taskOfItem(tx, me.businessId, id), true);
    // Deleted while we waited for the project lock.
    if (!(await checklistOf(tx, me.businessId, row.id)).some((item) => item.id === id)) throw new Refusal('not_found');
    return writeItemDone(tx, me.businessId, me.userId, row.id, id, done);
  }, true);
}

export async function addMyComment(request: OwnerRequest, taskId: string, input: unknown) {
  return employeeOperation(request, async (tx, me) => {
    const { body } = parse(commentInput, input);
    const row = await myTask(tx, me, pathId(taskId), true);
    return { event: await insertComment(tx, me.businessId, row.id, me.userId, body, me.employeeId) };
  }, true);
}
