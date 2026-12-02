import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { employee, location, task, taskAttachment, taskChecklistItem, taskEvent, taskProject, taskRecurrence } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';

/**
 * The Tasks section of an Article 20 export (the project documentation
 * §3d.6): the tasks assigned to the subject or completed by their login, the
 * recurrences assigned to them, the checklist items they ticked, the
 * comments they wrote and the files they uploaded. A task carries its own text and nothing about other
 * people: not who created it, who completed it or who else is on it. A
 * colleague's comment is never included.
 */
export type TasksExport = {
  tasks: {
    title: string;
    notes: string | null;
    projectName: string;
    /** Null for a business-wide project. */
    locationName: string | null;
    /** A wall-clock date and time in the business's time zone. */
    dueOn: string | null;
    dueTime: string | null;
    completedAt: string | null;
  }[];
  recurrences: {
    title: string;
    notes: string | null;
    projectName: string;
    locationName: string | null;
    /** ISO weekdays, 1 = Monday … 7 = Sunday. */
    weekdays: number[];
    startsOn: string;
    endsOn: string | null;
    /** A wall-clock time in the business's time zone. */
    dueTime: string | null;
    checklist: string[];
    pausedAt: string | null;
  }[];
  checklistTicks: { text: string; taskTitle: string; doneAt: string }[];
  comments: { body: string; taskTitle: string; createdAt: string }[];
  /**
   * Their files on tasks and in comments (§3d.8), with the stored bytes as the
   * portrait carries them; a file staff removed keeps its name and has no bytes.
   */
  attachments: {
    name: string | null;
    kind: 'image' | 'pdf';
    byteSize: number;
    taskTitle: string;
    onComment: boolean;
    createdAt: string;
    removedAt: string | null;
    file: { contentType: string; encoding: 'base64'; data: string } | null;
  }[];
};

/**
 * The caller owns the transaction and the tenant context, like
 * `exportMyAttendance`. `userId` is the subject's login; without one (an
 * erased person) nothing they ticked or wrote can be found, and only the tasks
 * and recurrences still assigned to them are exported. No module gate: the
 * data outlives it.
 */
export async function exportMyTasks(tx: Tx, businessId: string, employeeId: string, userId: string | null): Promise<TasksExport> {
  const tasks = await tx
    .select({
      title: task.title,
      notes: task.notes,
      projectName: taskProject.name,
      locationName: location.name,
      dueOn: task.dueOn,
      dueTime: task.dueTime,
      completedAt: task.completedAt,
    })
    .from(task)
    .innerJoin(taskProject, and(eq(taskProject.id, task.projectId), eq(taskProject.businessId, task.businessId)))
    .leftJoin(location, and(eq(location.id, taskProject.locationId), eq(location.businessId, taskProject.businessId)))
    .where(and(
      eq(task.businessId, businessId),
      userId === null
        ? eq(task.assigneeEmployeeId, employeeId)
        : or(eq(task.assigneeEmployeeId, employeeId), eq(task.completedByUserId, userId)),
    ))
    .orderBy(asc(task.createdAt), asc(task.id));

  const recurrences = await tx
    .select({
      title: taskRecurrence.title,
      notes: taskRecurrence.notes,
      projectName: taskProject.name,
      locationName: location.name,
      weekdays: taskRecurrence.weekdays,
      startsOn: taskRecurrence.startsOn,
      endsOn: taskRecurrence.endsOn,
      dueTime: taskRecurrence.dueTime,
      checklist: taskRecurrence.checklist,
      pausedAt: taskRecurrence.pausedAt,
    })
    .from(taskRecurrence)
    .innerJoin(taskProject, and(eq(taskProject.id, taskRecurrence.projectId), eq(taskProject.businessId, taskRecurrence.businessId)))
    .leftJoin(location, and(eq(location.id, taskProject.locationId), eq(location.businessId, taskProject.businessId)))
    .where(and(eq(taskRecurrence.businessId, businessId), eq(taskRecurrence.assigneeEmployeeId, employeeId)))
    .orderBy(asc(taskRecurrence.createdAt), asc(taskRecurrence.id));

  const ticks = userId === null ? [] : await tx
    .select({ text: taskChecklistItem.text, taskTitle: task.title, doneAt: taskChecklistItem.doneAt })
    .from(taskChecklistItem)
    .innerJoin(task, and(eq(task.id, taskChecklistItem.taskId), eq(task.businessId, taskChecklistItem.businessId)))
    .where(and(
      eq(taskChecklistItem.businessId, businessId),
      eq(taskChecklistItem.doneByUserId, userId),
      isNotNull(taskChecklistItem.doneAt),
    ))
    .orderBy(asc(taskChecklistItem.doneAt), asc(taskChecklistItem.id));

  const comments = userId === null ? [] : await tx
    .select({ body: taskEvent.body, taskTitle: task.title, createdAt: taskEvent.createdAt })
    .from(taskEvent)
    .innerJoin(task, and(eq(task.id, taskEvent.taskId), eq(task.businessId, taskEvent.businessId)))
    .where(and(
      eq(taskEvent.businessId, businessId),
      eq(taskEvent.kind, 'comment'),
      eq(taskEvent.actorUserId, userId),
    ))
    .orderBy(asc(taskEvent.createdAt), asc(taskEvent.id));

  const files = userId === null ? [] : await tx
    .select({
      name: taskAttachment.name, kind: taskAttachment.kind, byteSize: taskAttachment.byteSize, taskTitle: task.title,
      eventId: taskAttachment.eventId, createdAt: taskAttachment.createdAt, removedAt: taskAttachment.removedAt,
      contentType: taskAttachment.contentType, bytes: taskAttachment.bytes,
    })
    .from(taskAttachment)
    .innerJoin(task, and(eq(task.id, taskAttachment.taskId), eq(task.businessId, taskAttachment.businessId)))
    .where(and(eq(taskAttachment.businessId, businessId), eq(taskAttachment.uploadedByUserId, userId)))
    .orderBy(asc(taskAttachment.createdAt), asc(taskAttachment.id));

  return {
    tasks: tasks.map((row) => ({ ...row, completedAt: row.completedAt?.toISOString() ?? null })),
    recurrences: recurrences.map((row) => ({ ...row, pausedAt: row.pausedAt?.toISOString() ?? null })),
    // Both filtered above: a tick has a time and a comment has a body (task_event_kind_ck).
    checklistTicks: ticks.map((row) => ({ ...row, doneAt: row.doneAt!.toISOString() })),
    comments: comments.map((row) => ({ ...row, body: row.body!, createdAt: row.createdAt.toISOString() })),
    attachments: files.map(({ eventId, contentType, bytes, ...row }) => ({
      ...row,
      onComment: eventId !== null,
      createdAt: row.createdAt.toISOString(),
      removedAt: row.removedAt?.toISOString() ?? null,
      file: bytes ? { contentType, encoding: 'base64' as const, data: bytes.toString('base64') } : null,
    })),
  };
}

/**
 * Where the given people's task records lie, Tasks' half of deciding whether a
 * location manager may carry out their export or erasure (`ownerOnlyAmong`,
 * like `attendanceLocations`): the projects of tasks assigned to them or
 * completed by their login, of items they ticked, comments they wrote and
 * files they uploaded, of recurrences assigned to them, and projects, tasks
 * and recurrences they created. Business-wide projects return a null location,
 * which no manager's locations include.
 */
export async function tasksLocations(tx: Tx, businessId: string, employeeIds: string[]): Promise<{ employeeId: string; locationId: string | null }[]> {
  if (employeeIds.length === 0) return [];
  const people = and(eq(employee.businessId, businessId), inArray(employee.id, employeeIds));
  const projectOf = (projectId: typeof task.projectId | typeof taskRecurrence.projectId) =>
    and(eq(taskProject.id, projectId), eq(taskProject.businessId, businessId));
  const columns = { employeeId: employee.id, locationId: taskProject.locationId };

  const tasked = await tx.selectDistinct(columns).from(task)
    .innerJoin(employee, and(eq(employee.businessId, task.businessId), or(eq(task.assigneeEmployeeId, employee.id), eq(task.completedByUserId, employee.userId))))
    .innerJoin(taskProject, projectOf(task.projectId))
    .where(and(eq(task.businessId, businessId), people));
  const ticked = await tx.selectDistinct(columns).from(taskChecklistItem)
    .innerJoin(employee, and(eq(employee.businessId, taskChecklistItem.businessId), eq(employee.userId, taskChecklistItem.doneByUserId)))
    .innerJoin(task, and(eq(task.id, taskChecklistItem.taskId), eq(task.businessId, taskChecklistItem.businessId)))
    .innerJoin(taskProject, projectOf(task.projectId))
    .where(and(eq(taskChecklistItem.businessId, businessId), isNotNull(taskChecklistItem.doneAt), people));
  const commented = await tx.selectDistinct(columns).from(taskEvent)
    .innerJoin(employee, and(eq(employee.businessId, taskEvent.businessId), eq(employee.userId, taskEvent.actorUserId)))
    .innerJoin(task, and(eq(task.id, taskEvent.taskId), eq(task.businessId, taskEvent.businessId)))
    .innerJoin(taskProject, projectOf(task.projectId))
    .where(and(eq(taskEvent.businessId, businessId), eq(taskEvent.kind, 'comment'), people));
  const uploaded = await tx.selectDistinct(columns).from(taskAttachment)
    .innerJoin(employee, and(eq(employee.businessId, taskAttachment.businessId), eq(employee.userId, taskAttachment.uploadedByUserId)))
    .innerJoin(task, and(eq(task.id, taskAttachment.taskId), eq(task.businessId, taskAttachment.businessId)))
    .innerJoin(taskProject, projectOf(task.projectId))
    .where(and(eq(taskAttachment.businessId, businessId), people));
  const recurring = await tx.selectDistinct(columns).from(taskRecurrence)
    .innerJoin(employee, and(eq(employee.id, taskRecurrence.assigneeEmployeeId), eq(employee.businessId, taskRecurrence.businessId)))
    .innerJoin(taskProject, projectOf(taskRecurrence.projectId))
    .where(and(eq(taskRecurrence.businessId, businessId), people));
  const createdProjects = await tx.selectDistinct(columns).from(taskProject)
    .innerJoin(employee, and(eq(employee.businessId, taskProject.businessId), eq(employee.userId, taskProject.createdByUserId)))
    .where(and(eq(taskProject.businessId, businessId), people));
  const createdTasks = await tx.selectDistinct(columns).from(task)
    .innerJoin(employee, and(eq(employee.businessId, task.businessId), eq(employee.userId, task.createdByUserId)))
    .innerJoin(taskProject, projectOf(task.projectId))
    .where(and(eq(task.businessId, businessId), people));
  const createdRecurrences = await tx.selectDistinct(columns).from(taskRecurrence)
    .innerJoin(employee, and(eq(employee.businessId, taskRecurrence.businessId), eq(employee.userId, taskRecurrence.createdByUserId)))
    .innerJoin(taskProject, projectOf(taskRecurrence.projectId))
    .where(and(eq(taskRecurrence.businessId, businessId), people));
  return [...tasked, ...ticked, ...commented, ...uploaded, ...recurring, ...createdProjects, ...createdTasks, ...createdRecurrences];
}
