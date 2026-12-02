import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '@/db/tx';
import { personName } from '@/lib/people/person-name';
import { isOverdue, type Clock } from './core';

/** One task as every view shows it. Dates are tenant-local `YYYY-MM-DD`, times `HH:MM`, instants ISO. */
export type TaskView = {
  id: string;
  projectId: string;
  sectionId: string;
  /** Dense from 0 within the section, completed tasks included; a move's `index` is this. */
  position: number;
  title: string;
  notes: string | null;
  assigneeEmployeeId: string | null;
  assigneeName: string | null;
  dueOn: string | null;
  dueTime: string | null;
  completedAt: string | null;
  /** Null while open, and on a completed task whose completer was erased (§3d.6). */
  completedByUserId: string | null;
  recurrenceId: string | null;
  checklistDone: number;
  checklistTotal: number;
  overdue: boolean;
  createdAt: string;
  updatedAt: string;
};

/** A task on the employee's own list, which spans projects. */
export type MyTaskView = TaskView & {
  projectName: string;
  locationId: string | null;
  locationName: string | null;
  sectionName: string;
  /** Unassigned: a shared task of the employee's shift (§3d.3), the only unassigned task they reach. */
  shared: boolean;
};

type Row = {
  id: string; project_id: string; section_id: string; position: number; title: string; notes: string | null;
  assignee_employee_id: string | null; assignee_first_name: string | null; assignee_last_name: string | null;
  due_on: string | null; due_time: string | null; completed_at: string | null; completed_by_user_id: string | null;
  recurrence_id: string | null; checklist_total: number; checklist_done: number;
  created_at: string; updated_at: string;
  project_name: string; location_id: string | null; location_name: string | null; section_name: string;
};

const instant = (epoch: string | null) => (epoch === null ? null : new Date(Number(epoch) * 1000).toISOString());

// Epochs and `to_char` rather than the driver's text forms, which `new Date`
// does not parse portably (as `modules/attendance/server/clock.ts`).
async function select(tx: Tx, businessId: string, where: SQL, orderBy: SQL): Promise<Row[]> {
  const { rows } = await tx.execute(sql`
    select t.id, t.project_id, t.section_id, t.position, t.title, t.notes,
      t.assignee_employee_id, e.first_name as assignee_first_name, e.last_name as assignee_last_name,
      to_char(t.due_on, 'YYYY-MM-DD') as due_on, to_char(t.due_time, 'HH24:MI') as due_time,
      extract(epoch from t.completed_at) as completed_at, t.completed_by_user_id, t.recurrence_id,
      coalesce(c.total, 0)::int as checklist_total, coalesce(c.done, 0)::int as checklist_done,
      extract(epoch from t.created_at) as created_at, extract(epoch from t.updated_at) as updated_at,
      p.name as project_name, p.location_id, l.name as location_name, s.name as section_name
    from tasks.task t
    join tasks.project p on p.id = t.project_id and p.business_id = t.business_id
    join tasks.section s on s.id = t.section_id and s.business_id = t.business_id
    left join public.location l on l.id = p.location_id and l.business_id = p.business_id
    left join public.employee e on e.id = t.assignee_employee_id and e.business_id = t.business_id
    left join lateral (
      select count(*) as total, count(ci.done_at) as done from tasks.checklist_item ci
      where ci.business_id = t.business_id and ci.task_id = t.id
    ) c on true
    where t.business_id = ${businessId} and ${where}
    order by ${orderBy}`);
  return rows as Row[];
}

function toTask(row: Row, clock: Clock): TaskView {
  const view = {
    id: row.id,
    projectId: row.project_id,
    sectionId: row.section_id,
    position: row.position,
    title: row.title,
    notes: row.notes,
    assigneeEmployeeId: row.assignee_employee_id,
    assigneeName: row.assignee_employee_id === null ? null
      : personName({ firstName: row.assignee_first_name ?? '', lastName: row.assignee_last_name ?? '' }),
    dueOn: row.due_on,
    dueTime: row.due_time,
    completedAt: instant(row.completed_at),
    completedByUserId: row.completed_by_user_id,
    recurrenceId: row.recurrence_id,
    checklistDone: row.checklist_done,
    checklistTotal: row.checklist_total,
    createdAt: instant(row.created_at)!,
    updatedAt: instant(row.updated_at)!,
  };
  return { ...view, overdue: isOverdue(view, clock) };
}

const boardOrder = sql`s.position, t.position, t.id`;

export async function loadTasks(tx: Tx, businessId: string, clock: Clock, where: SQL, orderBy: SQL = boardOrder): Promise<TaskView[]> {
  return (await select(tx, businessId, where, orderBy)).map((row) => toTask(row, clock));
}

export async function loadMyTasks(tx: Tx, businessId: string, clock: Clock, where: SQL, orderBy: SQL): Promise<MyTaskView[]> {
  return (await select(tx, businessId, where, orderBy)).map((row) => ({
    ...toTask(row, clock),
    projectName: row.project_name,
    locationId: row.location_id,
    locationName: row.location_name,
    sectionName: row.section_name,
    shared: row.assignee_employee_id === null,
  }));
}

export async function loadTask(tx: Tx, businessId: string, clock: Clock, taskId: string): Promise<TaskView> {
  const [view] = await loadTasks(tx, businessId, clock, sql`t.id = ${taskId}`);
  return view;
}

export const taskIdsIn = (ids: string[]) => sql`t.id = any(${sql.param(ids)}::uuid[])`;
