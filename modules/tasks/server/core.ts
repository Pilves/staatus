import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { employee, task, taskProject, taskSection } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { authorizeIdentity } from '@/lib/auth/access';
import { employeeAccess, type EmployeeIdentity } from '@/lib/auth/employee-access';
import { sessionCookieName } from '@/lib/auth/http';
import { validateSession } from '@/lib/auth/session';
import {
  inLocationScope,
  tenantStaffAccess,
  type OwnerAccessError,
  type OwnerRequest,
  type TenantStaffAccess,
} from '@/lib/auth/tenant-access';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { leftBy } from '@/lib/people/left';
import { parseHost } from '@/lib/tenant/host';
import { resolveBusinessId } from '@/lib/tenant/resolver';
import { requireTasksEnabled } from './module-gate';

// The frame every Tasks operation runs in (§3d.4): the caller's authority, one
// tenant transaction, the module gate inside it, and refusals that roll the
// transaction back. A refusal is thrown, not returned, so a batch that fails on
// its last item has written nothing (§3d.3 "Batch writes").

export type TaskError =
  | OwnerAccessError
  | 'module_disabled'
  | 'invalid_input'
  | 'assignee_not_eligible'
  | 'assignee_left'
  | 'project_archived'
  | 'project_not_empty'
  | 'last_section'
  | 'unsupported_type'
  | 'too_large'
  | 'invalid_image'
  | 'attachment_limit'
  | 'storage_full';

export type Refused = { error: TaskError };

export class Refusal extends Error {
  constructor(readonly code: TaskError) {
    super(code);
  }
}

/**
 * Staff authority for Tasks. `tenantStaffAccess` refuses a location manager who
 * holds no location, because elsewhere such a manager must not read the tenant;
 * Tasks gives them the business-wide projects (§3d.3), so exactly that refusal
 * is reopened with an empty location list. Every other refusal stands, and the
 * empty list matches no location, no location project and nobody's people.
 */
export async function taskStaffAccess(request: OwnerRequest): Promise<TenantStaffAccess | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if (!('error' in access) || access.error !== 'forbidden') return access;
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant') return access;
  const businessId = await resolveBusinessId(host.subdomain);
  const token = request.cookies.get(sessionCookieName())?.value;
  const identity = businessId && token ? await validateSession(token) : null;
  if (!businessId || !identity || identity.isPlatformAdmin) return access;
  const member = await authorizeIdentity(identity, { kind: 'tenant', businessId });
  if (!member || member.kind !== 'tenant' || member.role !== 'location_manager') return access;
  return { businessId, userId: identity.id, role: 'location_manager', locationIds: [] };
}

async function inTasks<T>(businessId: string, fn: (tx: Tx) => Promise<T>): Promise<T | Refused> {
  try {
    return await withTenantContext(businessId, async (tx) => {
      const denied = requireTasksEnabled();
      if (denied) throw new Refusal(denied.error);
      return fn(tx);
    });
  } catch (error) {
    if (error instanceof Refusal) return { error: error.code };
    throw error;
  }
}

/** One staff operation: authority, then the tenant transaction with the gate. */
export async function staff<T>(
  request: OwnerRequest,
  fn: (tx: Tx, access: TenantStaffAccess) => Promise<T>,
): Promise<T | Refused> {
  const access = await taskStaffAccess(request);
  if ('error' in access) return access;
  // Capture before the write transaction: after erasure unlinks the login a
  // lookup by user alone would confuse an erased person with staff who never
  // had a person record in this business.
  const people = await withTenantContext(access.businessId, (tx) => tx.select({ id: employee.id }).from(employee)
    .where(and(eq(employee.businessId, access.businessId), eq(employee.userId, access.userId))).orderBy(asc(employee.id)));
  return inTasks(access.businessId, async (tx) => {
    if (people.length) await lockActors(tx, access.businessId, people.map(({ id }) => id), access.userId);
    return fn(tx, access);
  });
}

/** Order an already identified actor against erasure before locking Tasks rows. */
async function lockActors(tx: Tx, businessId: string, employeeIds: string[], userId: string) {
  const people = and(eq(employee.businessId, businessId), sql`${employee.id} = any(${sql.param(employeeIds)}::uuid[])`);
  await tx.select({ id: employee.id }).from(employee).where(people).orderBy(asc(employee.id)).for('share');
  // Read in a new statement after waiting for any in-flight erasure.
  const current = await tx.select({ userId: employee.userId, erasedAt: employee.erasedAt, hasLeft: leftBy('"employee"', sql`now()`) }).from(employee).where(people);
  if (current.length !== employeeIds.length || current.some((person) => person.erasedAt !== null || person.userId !== userId || person.hasLeft)) {
    throw new Refusal('forbidden');
  }
}

/** One employee operation (§3d.4 "Employee"): the person's own authority. */
export async function employeeOperation<T>(
  request: OwnerRequest,
  fn: (tx: Tx, me: EmployeeIdentity) => Promise<T>,
  write = false,
): Promise<T | Refused> {
  const me = await employeeAccess(request);
  if ('error' in me) return me;
  return inTasks(me.businessId, async (tx) => {
    if (write) {
      await lockActors(tx, me.businessId, [me.employeeId], me.userId);
    }
    return fn(tx, me);
  });
}

// --- Input -------------------------------------------------------------------

export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Refusal('invalid_input');
  return parsed.data;
}

/**
 * A path id that is not a uuid names nothing: `not_found`, never a database
 * error. Ids are lowercased like Postgres prints them, because the writes
 * compare them in JavaScript (an uppercase id of the same section is the same
 * section, not a move).
 */
export function pathId(value: string): string {
  if (!uuidPattern.test(value)) throw new Refusal('not_found');
  return value.toLowerCase();
}

export const uuid = z.string().regex(uuidPattern).transform((value) => value.toLowerCase());
// Trimmed and non-empty, like `lib/people/input.ts`; NUL would fail in Postgres.
export const text = (max: number) => z.string().max(max).transform((value) => value.trim())
  .refine((value) => value.length > 0 && !value.includes('\0'));
// Line breaks kept (§3d.2); blank notes are no notes.
export const notes = z.string().max(5000).refine((value) => !value.includes('\0'))
  .transform((value) => (value.trim() === '' ? null : value)).nullable();
export const dueOn = isoDateValue;
export const dueTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const index = z.number().int().safe();
/** Query strings carry `true`/`false`; the catalog passes booleans. */
export const flag = z.union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')]);

// --- Tenant clock ------------------------------------------------------------

/** "Today" and the wall-clock time in `business.time_zone` (§3d.3), on the database clock. */
export type Clock = { timeZone: string; today: string; now: string };

export async function tenantClock(tx: Tx, businessId: string): Promise<Clock> {
  const { rows } = await tx.execute(sql`
    select time_zone,
      to_char(now() at time zone time_zone, 'YYYY-MM-DD') as today,
      to_char(now() at time zone time_zone, 'HH24:MI:SS') as now
    from public.business where id = ${businessId}`);
  const [row] = rows as { time_zone: string; today: string; now: string }[];
  return { timeZone: row.time_zone, today: row.today, now: row.now };
}

/** Overdue (§3d.3): open, due before today, or today with its time already past. */
export function isOverdue(t: { completedAt: unknown; dueOn: string | null; dueTime: string | null }, clock: Clock) {
  if (t.completedAt !== null || t.dueOn === null) return false;
  return t.dueOn < clock.today || (t.dueOn === clock.today && t.dueTime !== null && t.dueTime < clock.now);
}

// --- Projects and their lock ----------------------------------------------------

export type ProjectRow = { id: string; locationId: string | null; name: string; archivedAt: Date | null };

const projectColumns = {
  id: taskProject.id,
  locationId: taskProject.locationId,
  name: taskProject.name,
  archivedAt: taskProject.archivedAt,
};

/** Owner: every project; a location manager: their locations' and the business-wide ones (§3d.3). */
export function seesProject(access: TenantStaffAccess, locationId: string | null): boolean {
  return locationId === null || inLocationScope(access, locationId);
}

/**
 * The project row. A write takes it `for update` first (§3d.3 "Order"): every
 * write in a project serializes on this row, so positions are rewritten by one
 * transaction at a time and an archive cannot slip between check and write.
 */
export async function projectRow(tx: Tx, businessId: string, projectId: string, write: boolean): Promise<ProjectRow> {
  const query = tx.select(projectColumns).from(taskProject)
    .where(and(eq(taskProject.id, projectId), eq(taskProject.businessId, businessId)));
  const [row] = write ? await query.for('update') : await query;
  if (!row) throw new Refusal('not_found');
  return row;
}

/**
 * RLS answers "is it this tenant's" with nothing; the scope answers "is it this
 * manager's" with `forbidden`, before anything about the project is revealed.
 */
export async function staffProject(tx: Tx, access: TenantStaffAccess, projectId: string, write: boolean) {
  const row = await projectRow(tx, access.businessId, projectId, write);
  if (!seesProject(access, row.locationId)) throw new Refusal('forbidden');
  if (write && row.archivedAt) throw new Refusal('project_archived');
  return row;
}

// --- Rows the writes act on -------------------------------------------------

export type TaskRow = {
  id: string;
  projectId: string;
  sectionId: string;
  position: number;
  title: string;
  notes: string | null;
  assigneeEmployeeId: string | null;
  dueOn: string | null;
  dueTime: string | null;
  completedAt: Date | null;
};

const taskRowColumns = {
  id: task.id,
  projectId: task.projectId,
  sectionId: task.sectionId,
  position: task.position,
  title: task.title,
  notes: task.notes,
  assigneeEmployeeId: task.assigneeEmployeeId,
  dueOn: task.dueOn,
  dueTime: task.dueTime,
  completedAt: task.completedAt,
};

/** Rows in the project whose lock the caller holds; `time` comes back with seconds. */
export async function taskRows(tx: Tx, businessId: string, ids: string[]): Promise<TaskRow[]> {
  if (ids.length === 0) return [];
  const rows = await tx.select(taskRowColumns).from(task)
    .where(and(eq(task.businessId, businessId), sql`${task.id} = any(${sql.param(ids)}::uuid[])`));
  return rows.map((row) => ({ ...row, dueTime: row.dueTime?.slice(0, 5) ?? null }));
}

/** The project a task belongs to, before its lock is taken; a task never changes project. */
export async function projectOfTask(tx: Tx, businessId: string, taskId: string): Promise<string> {
  const [row] = await tx.select({ projectId: task.projectId }).from(task)
    .where(and(eq(task.id, taskId), eq(task.businessId, businessId)));
  if (!row) throw new Refusal('not_found');
  return row.projectId;
}

/** A staff write on one task: the project locked first, then the task read under it. */
export async function lockStaffTask(tx: Tx, access: TenantStaffAccess, taskId: string) {
  const project = await staffProject(tx, access, await projectOfTask(tx, access.businessId, taskId), true);
  const [row] = await taskRows(tx, access.businessId, [taskId]);
  if (!row) throw new Refusal('not_found');
  return { project, task: row };
}

export type SectionView = { id: string; name: string; position: number };

export async function projectSections(tx: Tx, businessId: string, projectId: string): Promise<SectionView[]> {
  return tx.select({ id: taskSection.id, name: taskSection.name, position: taskSection.position })
    .from(taskSection)
    .where(and(eq(taskSection.businessId, businessId), eq(taskSection.projectId, projectId)))
    .orderBy(asc(taskSection.position), asc(taskSection.id));
}

/** A section of a project the caller already locked; anything else is input that names nothing usable. */
export async function sectionIn(tx: Tx, businessId: string, projectId: string, sectionId: string) {
  const [row] = await tx.select({ id: taskSection.id }).from(taskSection)
    .where(and(eq(taskSection.id, sectionId), eq(taskSection.businessId, businessId), eq(taskSection.projectId, projectId)));
  if (!row) throw new Refusal('invalid_input');
  return row.id;
}

/** The project of a section, locked for a staff write. */
export async function lockStaffSection(tx: Tx, access: TenantStaffAccess, sectionId: string) {
  const [peek] = await tx.select({ projectId: taskSection.projectId }).from(taskSection)
    .where(and(eq(taskSection.id, sectionId), eq(taskSection.businessId, access.businessId)));
  if (!peek) throw new Refusal('not_found');
  const project = await staffProject(tx, access, peek.projectId, true);
  // Deleted while we waited for the lock.
  const sections = await projectSections(tx, access.businessId, project.id);
  if (!sections.some((section) => section.id === sectionId)) throw new Refusal('not_found');
  return { project, sections };
}
