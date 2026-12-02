import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { taskRecurrence } from '@/db/schema';
import type { Tx } from '@/db/tx';
import type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
import { personName } from '@/lib/people/person-name';
import { requireAssignable } from './assignees';
import {
  dueOn as isoDate, dueTime, notes, parse, pathId, projectSections, Refusal, sectionIn, staff, staffProject,
  tenantClock, text, uuid, type Clock,
} from './core';
import { TASK_BODY_BYTES } from './http';
import { generateOccurrences } from './recurrence-generate';

// Recurrence operations (§3d.4 recurrence create/update/pause/delete). Each
// write locks the project row first, like every project write, so it is ordered
// against the scan; one that leaves the recurrence active creates its missing
// dates at once, so this week's tasks appear without waiting for the scan.

/** Notes and fifty checklist items: 15,000 characters at up to three bytes each, with room for JSON escapes. */
export const RECURRENCE_BODY_BYTES = 2 * TASK_BODY_BYTES;

const weekdays = z.array(z.number().int().min(1).max(7)).min(1).max(7)
  .refine((days) => new Set(days).size === days.length)
  .transform((days) => [...days].sort((a, b) => a - b));
const checklist = z.array(text(200)).max(50);

const fields = {
  sectionId: uuid,
  title: text(200),
  notes: notes.optional(),
  checklist: checklist.optional(),
  assigneeEmployeeId: uuid.nullable().optional(),
  dueTime: dueTime.nullable().optional(),
  weekdays,
  startsOn: isoDate,
  endsOn: isoDate.nullable().optional(),
};
const createInput = z.object({ ...fields, startsOn: isoDate.optional() }).strict();
const patchInput = z.object({
  sectionId: fields.sectionId.optional(),
  title: fields.title.optional(),
  notes: fields.notes,
  checklist: fields.checklist,
  assigneeEmployeeId: fields.assigneeEmployeeId,
  dueTime: fields.dueTime,
  weekdays: fields.weekdays.optional(),
  startsOn: fields.startsOn.optional(),
  endsOn: fields.endsOn,
}).strict().refine((value) => Object.keys(value).length > 0);

export type RecurrenceView = {
  id: string;
  sectionId: string;
  sectionName: string;
  title: string;
  notes: string | null;
  checklist: string[];
  assigneeEmployeeId: string | null;
  assigneeName: string | null;
  dueTime: string | null;
  /** ISO weekdays, 1 = Monday; all seven is daily. */
  weekdays: number[];
  startsOn: string;
  endsOn: string | null;
  paused: boolean;
  /** The tasks it created for today and the six days after, in date order. */
  upcoming: { taskId: string; occursOn: string; completed: boolean }[];
};

type Row = {
  id: string; section_id: string; section_name: string; title: string; notes: string | null; checklist: string[];
  assignee_employee_id: string | null; first_name: string | null; last_name: string | null; due_time: string | null;
  weekdays: number[]; starts_on: string; ends_on: string | null; paused: boolean;
  upcoming: { taskId: string; occursOn: string; completed: boolean }[];
};

async function recurrenceViews(tx: Tx, businessId: string, clock: Clock, projectId: string, id?: string): Promise<RecurrenceView[]> {
  const { rows } = await tx.execute(sql`
    select r.id, r.section_id, s.name as section_name, r.title, r.notes, r.checklist, r.assignee_employee_id,
      e.first_name, e.last_name, to_char(r.due_time, 'HH24:MI') as due_time, r.weekdays,
      to_char(r.starts_on, 'YYYY-MM-DD') as starts_on, to_char(r.ends_on, 'YYYY-MM-DD') as ends_on,
      r.paused_at is not null as paused,
      coalesce((
        select json_agg(json_build_object(
          'taskId', t.id, 'occursOn', to_char(t.occurs_on, 'YYYY-MM-DD'), 'completed', t.completed_at is not null
        ) order by t.occurs_on)
        from tasks.task t
        where t.business_id = r.business_id and t.recurrence_id = r.id
          and t.occurs_on between ${clock.today}::date and ${clock.today}::date + 6
      ), '[]'::json) as upcoming
    from tasks.recurrence r
    join tasks.section s on s.id = r.section_id and s.business_id = r.business_id
    left join public.employee e on e.id = r.assignee_employee_id and e.business_id = r.business_id
    where r.business_id = ${businessId} and r.project_id = ${projectId} ${id ? sql`and r.id = ${id}` : sql``}
    order by r.created_at, r.id`);
  return (rows as Row[]).map((row) => ({
    id: row.id,
    sectionId: row.section_id,
    sectionName: row.section_name,
    title: row.title,
    notes: row.notes,
    checklist: row.checklist,
    assigneeEmployeeId: row.assignee_employee_id,
    assigneeName: row.assignee_employee_id === null ? null
      : personName({ firstName: row.first_name ?? '', lastName: row.last_name ?? '' }),
    dueTime: row.due_time,
    weekdays: row.weekdays,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    paused: row.paused,
    upcoming: row.upcoming,
  }));
}

async function recurrenceView(tx: Tx, businessId: string, clock: Clock, projectId: string, id: string) {
  const [view] = await recurrenceViews(tx, businessId, clock, projectId, id);
  return view;
}

/**
 * The recurrence's project locked for a staff write, then the row re-read under
 * it: deleted while we waited is `not_found`.
 */
async function lockStaffRecurrence(tx: Tx, access: TenantStaffAccess, recurrenceId: string) {
  const where = and(eq(taskRecurrence.id, recurrenceId), eq(taskRecurrence.businessId, access.businessId));
  const [peek] = await tx.select({ projectId: taskRecurrence.projectId }).from(taskRecurrence).where(where);
  if (!peek) throw new Refusal('not_found');
  const project = await staffProject(tx, access, peek.projectId, true);
  const [row] = await tx.select({
    startsOn: taskRecurrence.startsOn,
    endsOn: taskRecurrence.endsOn,
    assigneeEmployeeId: taskRecurrence.assigneeEmployeeId,
  }).from(taskRecurrence).where(where);
  if (!row) throw new Refusal('not_found');
  return { project, row };
}

/**
 * §3d.7's recurrences screen in one read: the project, its sections for the
 * picker and its recurrences with the tasks each created this week.
 */
export async function listRecurrences(request: OwnerRequest, projectId: string) {
  return staff(request, async (tx, access) => {
    const project = await staffProject(tx, access, pathId(projectId), false);
    const clock = await tenantClock(tx, access.businessId);
    const { rows } = project.locationId === null ? { rows: [] } : await tx.execute(sql`
      select name from public.location where id = ${project.locationId} and business_id = ${access.businessId}`);
    return {
      project: {
        id: project.id,
        name: project.name,
        locationId: project.locationId,
        locationName: (rows[0] as { name: string } | undefined)?.name ?? null,
        archived: project.archivedAt !== null,
      },
      sections: await projectSections(tx, access.businessId, project.id),
      recurrences: await recurrenceViews(tx, access.businessId, clock, project.id),
      today: clock.today,
      timeZone: clock.timeZone,
    };
  });
}

/**
 * §3d.4 recurrence `create`, on a location project only (§3d.2). It starts
 * today unless told otherwise, and its dates up to six days ahead are created
 * in the same transaction. The assignee is checked as an assignment from its
 * first date: someone who has left by then is refused.
 */
export async function createRecurrence(request: OwnerRequest, projectId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(createInput, input);
    const project = await staffProject(tx, access, pathId(projectId), true);
    if (project.locationId === null) throw new Refusal('invalid_input');
    await sectionIn(tx, access.businessId, project.id, data.sectionId);
    const clock = await tenantClock(tx, access.businessId);
    const startsOn = data.startsOn ?? clock.today;
    if (data.endsOn && data.endsOn < startsOn) throw new Refusal('invalid_input');
    await requireAssignable(tx, access, project, [{ employeeId: data.assigneeEmployeeId, dueOn: startsOn }]);
    const [created] = await tx.insert(taskRecurrence).values({
      businessId: access.businessId,
      projectId: project.id,
      sectionId: data.sectionId,
      title: data.title,
      notes: data.notes ?? null,
      checklist: data.checklist ?? [],
      assigneeEmployeeId: data.assigneeEmployeeId ?? null,
      dueTime: data.dueTime ?? null,
      weekdays: data.weekdays,
      startsOn,
      endsOn: data.endsOn ?? null,
      createdByUserId: access.userId,
    }).returning({ id: taskRecurrence.id });
    const generated = await generateOccurrences(tx, access.businessId, project, clock.today, created.id);
    return { recurrence: await recurrenceView(tx, access.businessId, clock, project.id, created.id), generated };
  });
}

/**
 * §3d.4 recurrence `update`. It changes the dates generated from now on: tasks
 * it already created are ordinary tasks and keep what they have (§3d.3). Dates
 * it newly covers this week (a weekday added, an earlier start) are created at once.
 * Only a changed assignee is checked: one who has since become ineligible stays
 * named until it is changed, as an assignment does, and the dates they cannot
 * hold are generated unassigned.
 */
export async function updateRecurrence(request: OwnerRequest, recurrenceId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const patch = parse(patchInput, input);
    const id = pathId(recurrenceId);
    const { project, row } = await lockStaffRecurrence(tx, access, id);
    if (patch.sectionId !== undefined) await sectionIn(tx, access.businessId, project.id, patch.sectionId);
    const startsOn = patch.startsOn ?? row.startsOn;
    const endsOn = patch.endsOn === undefined ? row.endsOn : patch.endsOn;
    if (endsOn !== null && endsOn < startsOn) throw new Refusal('invalid_input');
    if (patch.assigneeEmployeeId !== row.assigneeEmployeeId) {
      await requireAssignable(tx, access, project, [{ employeeId: patch.assigneeEmployeeId, dueOn: startsOn }]);
    }
    await tx.update(taskRecurrence).set({ ...patch, updatedAt: sql`now()` })
      .where(and(eq(taskRecurrence.id, id), eq(taskRecurrence.businessId, access.businessId)));
    const clock = await tenantClock(tx, access.businessId);
    const generated = await generateOccurrences(tx, access.businessId, project, clock.today, id);
    return { recurrence: await recurrenceView(tx, access.businessId, clock, project.id, id), generated };
  });
}

const pauseInput = z.object({ paused: z.boolean() }).strict();

/** §3d.4 recurrence `pause`: a paused recurrence generates nothing; resuming fills this week's missing dates. */
export async function pauseRecurrence(request: OwnerRequest, recurrenceId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const { paused } = parse(pauseInput, input);
    const id = pathId(recurrenceId);
    const { project } = await lockStaffRecurrence(tx, access, id);
    await tx.update(taskRecurrence).set({
      pausedAt: paused ? sql`coalesce(${taskRecurrence.pausedAt}, now())` : null,
      updatedAt: sql`now()`,
    }).where(and(eq(taskRecurrence.id, id), eq(taskRecurrence.businessId, access.businessId)));
    const clock = await tenantClock(tx, access.businessId);
    const generated = paused ? 0 : await generateOccurrences(tx, access.businessId, project, clock.today, id);
    return { recurrence: await recurrenceView(tx, access.businessId, clock, project.id, id), generated };
  });
}

/**
 * §3d.4 recurrence `delete`. Its tasks stay (§3d.3) and become tasks like any
 * other: `task_recurrence_fk` nulls only their `recurrence_id`, so each keeps
 * its `occurs_on` as history (§3d.2).
 */
export async function deleteRecurrence(request: OwnerRequest, recurrenceId: string) {
  return staff(request, async (tx, access) => {
    const id = pathId(recurrenceId);
    await lockStaffRecurrence(tx, access, id);
    await tx.delete(taskRecurrence).where(and(eq(taskRecurrence.id, id), eq(taskRecurrence.businessId, access.businessId)));
    return { deleted: true as const };
  });
}
