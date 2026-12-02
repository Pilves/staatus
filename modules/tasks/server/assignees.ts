import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { employee } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { employeeScope, type OwnerRequest, type TenantStaffAccess } from '@/lib/auth/tenant-access';
import { personName } from '@/lib/people/person-name';
import { dueOn, dueTime, parse, pathId, Refusal, staff, staffProject, tenantClock, type Clock, type ProjectRow } from './core';
import { shiftsOn, type ShiftOn } from './shifts';

// The assignee rule (§3d.3): a non-erased employee placed at the project's
// location — anyone non-erased for a business-wide project — and, for a
// location manager, one of their people (`employeeScope`); and not someone who
// has left by the task's day (ADR 0061). Checked when assigning; an assignment
// stays when the person later leaves the location.

/** `access` null is the system (the recurrence scan), which no manager's people limit. */
function eligible(businessId: string, project: Pick<ProjectRow, 'locationId'>, access: TenantStaffAccess | null) {
  return and(
    eq(employee.businessId, businessId),
    isNull(employee.erasedAt),
    project.locationId === null ? undefined : sql`exists (
      select 1 from public.employee_location el
      where el.employee_id = ${employee.id} and el.business_id = ${businessId}
        and el.location_id = ${project.locationId})`,
    access === null ? undefined : employeeScope(access, employee.id),
  );
}

/**
 * The day a task is held on: its due date, or today when it is undated or
 * overdue. Someone whose left date (a local day, ADR 0061) is on or before it
 * has left by then and cannot hold the task.
 */
const taskDay = (clock: Clock, due: string | null | undefined) => (due && due > clock.today ? due : clock.today);

/** An assignment to check: who, and the due date the task has after the write. */
export type Assignment = { employeeId: string | null | undefined; dueOn: string | null };

/**
 * Whether each assignment may stand, in order; one without an employee always
 * may. Every write that sets an assignee comes through here: a staff write with
 * its access (`requireAssignable`), the recurrence scan with `null`. As in ADR
 * 0026, the people's rows are first share-locked in id order and held to the
 * end of the transaction, and only then is the rule read, in a statement of its
 * own and so on a snapshot taken after the lock. An erasure (which updates the
 * row and unassigns open tasks, `anonymiseTasks`) is therefore either committed
 * and seen here as erased, or waits until this assignment has committed and
 * then unassigns it; marking someone as left updates the same row first, so its
 * date is seen here too.
 */
export async function assignable(
  tx: Tx, businessId: string, project: Pick<ProjectRow, 'locationId'>, access: TenantStaffAccess | null, assignments: Assignment[],
): Promise<boolean[]> {
  const wanted = [...new Set(assignments.flatMap(({ employeeId }) => (typeof employeeId === 'string' ? [employeeId] : [])))].sort();
  if (wanted.length === 0) return assignments.map(() => true);
  const named = sql`${employee.id} = any(${sql.param(wanted)}::uuid[])`;
  await tx.select({ id: employee.id }).from(employee)
    .where(and(eq(employee.businessId, businessId), named))
    .orderBy(asc(employee.id))
    .for('share');
  const found = new Map((await tx.select({ id: employee.id, leftOn: employee.leftOn }).from(employee)
    .where(and(eligible(businessId, project, access), named))).map((row) => [row.id, row.leftOn]));
  const clock = await tenantClock(tx, businessId);
  return assignments.map(({ employeeId, dueOn: due }) => {
    if (typeof employeeId !== 'string') return true;
    const leftOn = found.get(employeeId);
    return leftOn !== undefined && (leftOn === null || leftOn > taskDay(clock, due));
  });
}

/** Refuses a staff write unless every assignment is eligible (`assignable`). */
export async function requireAssignable(tx: Tx, access: TenantStaffAccess, project: ProjectRow, assignments: Assignment[]) {
  if ((await assignable(tx, access.businessId, project, access, assignments)).includes(false)) throw new Refusal('assignee_not_eligible');
}

/** A task with its holder and the due date it has after the write. */
type HolderRow = { id: string; assigneeEmployeeId: string | null; dueOn: string | null };

/**
 * The current holders of tasks, share-locked in id order and read after the
 * lock, as in `assignable`, each with whether they are erased or have left by
 * the task's day: a write that keeps someone on a task orders before or after
 * an erasure or a departure of theirs, and sees it once committed.
 */
async function lockHolders(tx: Tx, businessId: string, rows: HolderRow[]) {
  const held = rows.flatMap((row) => (row.assigneeEmployeeId === null ? [] : [{ taskId: row.id, employeeId: row.assigneeEmployeeId, dueOn: row.dueOn }]));
  const people = [...new Set(held.map((row) => row.employeeId))].sort();
  if (people.length === 0) return [];
  const named = and(eq(employee.businessId, businessId), sql`${employee.id} = any(${sql.param(people)}::uuid[])`);
  await tx.select({ id: employee.id }).from(employee).where(named).orderBy(asc(employee.id)).for('share');
  const found = new Map((await tx.select({ id: employee.id, erasedAt: employee.erasedAt, leftOn: employee.leftOn }).from(employee).where(named))
    .map((person) => [person.id, person]));
  const clock = await tenantClock(tx, businessId);
  return held.map((row) => {
    const person = found.get(row.employeeId)!;
    return { ...row, erased: person.erasedAt !== null, left: person.leftOn !== null && person.leftOn <= taskDay(clock, row.dueOn) };
  });
}

/**
 * The holders a reopen leaves off (§3d.6): someone erased, or who has left by
 * the task's day after the write. Erasure and the leaver rule keep such people
 * off open tasks; a completed task kept them only as history. The rows are
 * locked first (`lockHolders`), so a reopen orders before an erasure (which
 * then unassigns it) or after it (and sees the person erased).
 */
export async function departedHolders(tx: Tx, businessId: string, rows: HolderRow[]) {
  return (await lockHolders(tx, businessId, rows)).filter((row) => row.erased || row.left)
    .map(({ taskId, employeeId }) => ({ taskId, employeeId }));
}

/**
 * Refuses a due-date write that would keep an open task with someone who has
 * left by its new day (`assignee_left`, ADR 0061 amendment of 2026-11-06): the
 * write never unassigns them itself. `rows` carry the due date after the write.
 * An erased holder is not checked: erasure takes them off the task itself.
 */
export async function requireHoldersStay(tx: Tx, businessId: string, rows: HolderRow[]) {
  if ((await lockHolders(tx, businessId, rows)).some((row) => !row.erased && row.left)) throw new Refusal('assignee_left');
}

export type AssigneeOption = {
  employeeId: string;
  name: string;
  /** Their first published shift at the project's location on `dueOn`, tenant-local `HH:mm`; null when none or unranked. */
  shift: { start: string; end: string } | null;
  /** Ranked only: true when they have no published shift anywhere that day (§3d.3, "off"). */
  off?: boolean;
};

const assigneeQuery = z.object({ dueOn: dueOn.optional(), dueTime: dueTime.optional() }).strict();

/**
 * Eligible people for one project: those still here on the task's day
 * (`taskDay`), so someone who has left by then is in neither group. For a
 * location project with `dueOn`, under Scheduling access, they are ranked
 * (§3d.3 "Shift awareness"): those with a published shift there that day
 * first, by its start and then name, with its times; then the rest by name,
 * each with `off`. A business-wide project, no `dueOn` or no Scheduling
 * access: name order, `shift: null`, no `off`. `dueTime` is accepted and does
 * not change the order.
 */
export async function listAssignees(request: OwnerRequest, projectId: string, query: unknown = {}) {
  return staff(request, async (tx, access) => {
    const { dueOn: due } = parse(assigneeQuery, query);
    const project = await staffProject(tx, access, pathId(projectId), false);
    const clock = await tenantClock(tx, access.businessId);
    const day = taskDay(clock, due);
    const people = await tx.select({ id: employee.id, firstName: employee.firstName, lastName: employee.lastName, leftOn: employee.leftOn })
      .from(employee).where(eligible(access.businessId, project, access))
      .orderBy(asc(employee.firstName), asc(employee.lastName), asc(employee.id));
    const named = people.filter((person) => person.leftOn === null || person.leftOn > day)
      .map((person) => ({ employeeId: person.id, name: personName(person) }));
    const shifts = project.locationId === null || due === undefined ? null
      : await shiftsOn(tx, access.businessId, clock.timeZone, { from: due, to: due });
    if (shifts === null) return { assignees: named.map((person): AssigneeOption => ({ ...person, shift: null })) };

    const here = new Map<string, ShiftOn>();
    for (const shift of shifts) {
      if (shift.locationId === project.locationId && !here.has(shift.employeeId)) here.set(shift.employeeId, shift);
    }
    const working = new Set(shifts.map((shift) => shift.employeeId));
    const rank = (id: string) => (here.has(id) ? Date.parse(here.get(id)!.startsAt) : Number.MAX_SAFE_INTEGER);
    // Sorting is stable, so the name order survives within one start and among the rest.
    const assignees = [...named].sort((x, y) => rank(x.employeeId) - rank(y.employeeId)).map((person): AssigneeOption => {
      const shift = here.get(person.employeeId);
      return { ...person, shift: shift ? { start: shift.start, end: shift.end } : null, off: !working.has(person.employeeId) };
    });
    return { assignees };
  });
}
