import { and, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { location, taskProject, taskSection } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { inLocationScope, locationScopeSql, type OwnerRequest, type TenantStaffAccess } from '@/lib/auth/tenant-access';
import en from '@/messages/en.json';
import et from '@/messages/et.json';
import {
  dueOn as isoDate, flag, parse, pathId, projectRow, projectSections, Refusal, seesProject, staff, staffProject,
  tenantClock, text, uuid, type Clock, type SectionView,
} from './core';
import { weekShifts } from './shifts';
import { loadTasks, type TaskView } from './views';

export type ProjectView = {
  id: string;
  name: string;
  /** Null for a business-wide project. */
  locationId: string | null;
  locationName: string | null;
  archivedAt: string | null;
  createdAt: string;
  openCount: number;
  overdueCount: number;
  /** Today's progress: tasks due today, and how many of them are complete. */
  todayTotal: number;
  todayDone: number;
  /** Rename, archive and delete: a location project's in-scope staff, a business-wide one's owner (§3d.3). */
  canManage: boolean;
};

type SummaryRow = {
  id: string; name: string; location_id: string | null; location_name: string | null;
  archived_at: string | null; created_at: string;
  open_count: number; overdue_count: number; today_total: number; today_done: number;
};

const instant = (epoch: string | null) => (epoch === null ? null : new Date(Number(epoch) * 1000).toISOString());

/** Projects the caller sees, business-wide first, then by location and name, with their counts. */
async function projectSummaries(tx: Tx, access: TenantStaffAccess, clock: Clock, filter: SQL): Promise<ProjectView[]> {
  const { rows } = await tx.execute(sql`
    select p.id, p.name, p.location_id, l.name as location_name,
      extract(epoch from p.archived_at) as archived_at, extract(epoch from p.created_at) as created_at,
      count(t.id) filter (where t.completed_at is null)::int as open_count,
      count(t.id) filter (where t.completed_at is null and (t.due_on < ${clock.today}::date
        or (t.due_on = ${clock.today}::date and t.due_time < ${clock.now}::time)))::int as overdue_count,
      count(t.id) filter (where t.due_on = ${clock.today}::date)::int as today_total,
      count(t.id) filter (where t.due_on = ${clock.today}::date and t.completed_at is not null)::int as today_done
    from tasks.project p
    left join public.location l on l.id = p.location_id and l.business_id = p.business_id
    left join tasks.task t on t.project_id = p.id and t.business_id = p.business_id
    where p.business_id = ${access.businessId}
      and (p.location_id is null or ${locationScopeSql(access, sql`p.location_id`)})
      and ${filter}
    group by p.id, l.name
    order by p.location_id is not null, l.name, p.name, p.id`);
  return (rows as SummaryRow[]).map((row) => ({
    id: row.id,
    name: row.name,
    locationId: row.location_id,
    locationName: row.location_name,
    archivedAt: instant(row.archived_at),
    createdAt: instant(row.created_at)!,
    openCount: row.open_count,
    overdueCount: row.overdue_count,
    todayTotal: row.today_total,
    todayDone: row.today_done,
    canManage: row.location_id !== null || access.role === 'owner',
  }));
}

async function projectSummary(tx: Tx, access: TenantStaffAccess, clock: Clock, projectId: string) {
  const [view] = await projectSummaries(tx, access, clock, sql`p.id = ${projectId}`);
  return view;
}

const listQuery = z.object({ includeArchived: flag.optional() }).strict();

/** §3d.4 `listProjects`: archived projects only on request. */
export async function listProjects(request: OwnerRequest, query: unknown = {}) {
  return staff(request, async (tx, access) => {
    const { includeArchived } = parse(listQuery, query);
    const clock = await tenantClock(tx, access.businessId);
    return { projects: await projectSummaries(tx, access, clock, includeArchived ? sql`true` : sql`p.archived_at is null`) };
  });
}

const createInput = z.object({ name: text(120), locationId: uuid.nullable() }).strict();

const defaultSections = { en: en.TaskSections, et: et.TaskSections };

/**
 * §3d.4 `createProject`. An owner creates at any location or business-wide; a
 * location manager only at a location they manage. The default sections are
 * named in the creator's language (§3d.2): Opening, During shift, Closing for
 * a location, To do for the business.
 */
export async function createProject(request: OwnerRequest, input: unknown, locale: 'en' | 'et') {
  return staff(request, async (tx, access) => {
    const { name, locationId } = parse(createInput, input);
    if (locationId === null ? access.role !== 'owner' : !inLocationScope(access, locationId)) {
      throw new Refusal('forbidden');
    }
    if (locationId !== null) {
      const [found] = await tx.select({ id: location.id }).from(location)
        .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)));
      if (!found) throw new Refusal('invalid_input');
    }
    const [created] = await tx.insert(taskProject)
      .values({ businessId: access.businessId, locationId, name, createdByUserId: access.userId })
      .returning({ id: taskProject.id });
    const names = defaultSections[locale];
    const sectionNames = locationId === null ? [names.toDo] : [names.opening, names.duringShift, names.closing];
    await tx.insert(taskSection).values(sectionNames.map((sectionName, position) => ({
      businessId: access.businessId, projectId: created.id, name: sectionName, position,
    })));
    const clock = await tenantClock(tx, access.businessId);
    return {
      project: await projectSummary(tx, access, clock, created.id),
      sections: await projectSections(tx, access.businessId, created.id),
    };
  });
}

const updateInput = z.object({ name: text(120).optional(), archived: z.boolean().optional() }).strict()
  .refine((value) => value.name !== undefined || value.archived !== undefined);

/**
 * The project locked for its own rename, archive or delete. Not `staffProject`'s
 * archived refusal: an archived project still has to be unarchivable. A
 * business-wide project's are the owner's (§3d.3 "Who edits").
 */
async function manageableProject(tx: Tx, access: TenantStaffAccess, projectId: string) {
  const project = await projectRow(tx, access.businessId, projectId, true);
  if (!seesProject(access, project.locationId)) throw new Refusal('forbidden');
  if (project.locationId === null && access.role !== 'owner') throw new Refusal('forbidden');
  return project;
}

/**
 * §3d.4 `updateProject`: rename, archive, unarchive. An archived project
 * refuses every write but its own unarchiving, which may rename it too.
 */
export async function updateProject(request: OwnerRequest, projectId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const patch = parse(updateInput, input);
    const id = pathId(projectId);
    const project = await manageableProject(tx, access, id);
    if (project.archivedAt && patch.archived !== false) throw new Refusal('project_archived');
    await tx.update(taskProject).set({
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.archived === undefined ? {} : { archivedAt: patch.archived ? sql`coalesce(${taskProject.archivedAt}, now())` : null }),
      updatedAt: sql`now()`,
    }).where(and(eq(taskProject.id, id), eq(taskProject.businessId, access.businessId)));
    const clock = await tenantClock(tx, access.businessId);
    return { project: await projectSummary(tx, access, clock, id) };
  });
}

/** §3d.4 `deleteProject`: only with no tasks and no recurrences; otherwise it is archived (§3d.3 "Delete"). */
export async function deleteProject(request: OwnerRequest, projectId: string) {
  return staff(request, async (tx, access) => {
    const id = pathId(projectId);
    const project = await manageableProject(tx, access, id);
    if (project.archivedAt) throw new Refusal('project_archived');
    const { rows } = await tx.execute(sql`
      select exists (select 1 from tasks.task where business_id = ${access.businessId} and project_id = ${id})
        or exists (select 1 from tasks.recurrence where business_id = ${access.businessId} and project_id = ${id}) as used`);
    if ((rows[0] as { used: boolean }).used) throw new Refusal('project_not_empty');
    await tx.delete(taskProject).where(and(eq(taskProject.id, id), eq(taskProject.businessId, access.businessId)));
    return { deleted: true as const };
  });
}

/** Monday to Sunday around any date of the week, as tenant-local dates. */
function weekOf(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000);
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  return { from: monday.toISOString().slice(0, 10), to: sunday.toISOString().slice(0, 10) };
}

const boardQuery = z.object({ showCompleted: flag.optional(), week: isoDate.optional() }).strict();

export type BoardSection = SectionView & { tasks: TaskView[] };

/**
 * §3d.4 `getProjectBoard`, one read: the sections in order with their tasks in
 * order, open ones unless `showCompleted`. With `week` (any date of it), the
 * tasks due Monday to Sunday of that week plus the undated ones (the Week plan's
 * No date lane), and for a location project the shifts of each day (`shifts.ts`).
 */
export async function getProjectBoard(request: OwnerRequest, projectId: string, query: unknown = {}) {
  return staff(request, async (tx, access) => {
    const { showCompleted, week } = parse(boardQuery, query);
    const project = await staffProject(tx, access, pathId(projectId), false);
    const clock = await tenantClock(tx, access.businessId);
    const range = week ? weekOf(week) : null;
    const tasks = await loadTasks(tx, access.businessId, clock, and(
      sql`t.project_id = ${project.id}`,
      showCompleted ? undefined : sql`t.completed_at is null`,
      range ? sql`(t.due_on is null or t.due_on between ${range.from}::date and ${range.to}::date)` : undefined,
    )!);
    const sections: BoardSection[] = (await projectSections(tx, access.businessId, project.id))
      .map((section) => ({ ...section, tasks: tasks.filter((t) => t.sectionId === section.id) }));
    return {
      project: await projectSummary(tx, access, clock, project.id),
      sections,
      today: clock.today,
      timeZone: clock.timeZone,
      week: range,
      /** Who works at the project's location on each day of `week`; empty without a week, a location or Scheduling. */
      shifts: range && project.locationId !== null
        ? await weekShifts(tx, access.businessId, clock.timeZone, project.locationId, range) : [],
    };
  });
}
