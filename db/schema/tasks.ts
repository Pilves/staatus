import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { business, bytea, employee, location, user } from './public';

/**
 * Tasks module tables (the project documentation §3d.2, ADR 0056). Its own
 * Postgres schema, like attendance: modules never join another module's tables.
 *
 * Every table is tenant-scoped: `business_id NOT NULL`, ENABLE + FORCE ROW
 * LEVEL SECURITY and the `tenant_isolation` policy, appended to the migration
 * by hand because drizzle-kit does not emit policies.
 *
 * References to tenant rows are composite `(x_id, business_id)` keys (ADR 0003):
 * foreign key validation bypasses RLS, so a single-column key would let a row
 * point at another tenant's location or employee. A task's and a recurrence's
 * section key is `(section_id, project_id)` instead, which pins the section to
 * the row's own project and so, through the project, to its tenant. References
 * to `public.user` stay single-column and `set null`: identity is global.
 *
 * Assignee references never cascade: employees are anonymised, not deleted, and
 * a task outlives its assignee. Section references never cascade either, so
 * deleting a section that still holds tasks fails instead of taking them with
 * it; operations move them first (§3d.3). Deleting a recurrence keeps its tasks
 * and their `occurs_on`, nulling only `recurrence_id` (§3d.2).
 */
export const tasks = pgSchema('tasks');

// --- Enums -----------------------------------------------------------------

export const taskEventKind = tasks.enum('event_kind', ['comment', 'change']);

/** Only `assignee`, `due`, `section`, `completed` and `attachment` carry before/after values. */
export const taskEventField = tasks.enum('event_field', [
  'created',
  'title',
  'notes',
  'assignee',
  'due',
  'section',
  'completed',
  'checklist',
  'attachment',
]);

// --- Projects and sections ---------------------------------------------------

/** One location's project, or a business-wide one when `location_id` is null. */
export const taskProject = tasks.table(
  'project',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id'),
    name: text('name').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('project_location_idx').on(t.businessId, t.locationId),
    unique('project_id_business_id_uq').on(t.id, t.businessId),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'project_location_fk',
    }).onDelete('cascade'),
    check('project_name_ck', sql`char_length(trim(${t.name})) between 1 and 120`),
  ],
);

/** Ordered columns of a project; positions are dense from 0 within it. */
export const taskSection = tasks.table(
  'section',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    position: integer('position').notNull(),
  },
  (t) => [
    index('section_project_idx').on(t.businessId, t.projectId, t.position),
    unique('section_id_business_id_uq').on(t.id, t.businessId),
    // The target of the task and recurrence keys that keep a section in its project.
    unique('section_id_project_id_uq').on(t.id, t.projectId),
    foreignKey({
      columns: [t.projectId, t.businessId],
      foreignColumns: [taskProject.id, taskProject.businessId],
      name: 'section_project_fk',
    }).onDelete('cascade'),
    check('section_name_ck', sql`char_length(trim(${t.name})) between 1 and 80`),
    check('section_position_ck', sql`${t.position} >= 0`),
  ],
);

// --- Recurrence ------------------------------------------------------------

/**
 * A repeating task on a location project. The scan creates one ordinary task
 * per `(recurrence_id, occurs_on)`; `checklist` is a jsonb array of item texts.
 */
export const taskRecurrence = tasks.table(
  'recurrence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    sectionId: uuid('section_id').notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    checklist: jsonb('checklist').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    assigneeEmployeeId: uuid('assignee_employee_id'),
    dueTime: time('due_time'),
    // ISO-8601 weekdays, 1 = Monday … 7 = Sunday; all seven is daily.
    weekdays: smallint('weekdays').array().notNull(),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on'),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('recurrence_project_idx').on(t.businessId, t.projectId),
    unique('recurrence_id_business_id_uq').on(t.id, t.businessId),
    foreignKey({
      columns: [t.projectId, t.businessId],
      foreignColumns: [taskProject.id, taskProject.businessId],
      name: 'recurrence_project_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.sectionId, t.projectId],
      foreignColumns: [taskSection.id, taskSection.projectId],
      name: 'recurrence_section_fk',
    }),
    foreignKey({
      columns: [t.assigneeEmployeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'recurrence_assignee_fk',
    }),
    check('recurrence_title_ck', sql`char_length(trim(${t.title})) between 1 and 200`),
    check('recurrence_notes_ck', sql`char_length(${t.notes}) <= 5000`),
    // CASE, because AND does not promise to test the type before the length.
    check(
      'recurrence_checklist_ck',
      sql`case when jsonb_typeof(${t.checklist}) = 'array' then jsonb_array_length(${t.checklist}) <= 50 else false end`,
    ),
    // `<@` is false for an array holding a null, so this also refuses nulls.
    check(
      'recurrence_weekdays_ck',
      sql`cardinality(${t.weekdays}) between 1 and 7 and ${t.weekdays} <@ '{1,2,3,4,5,6,7}'::smallint[]`,
    ),
    check('recurrence_dates_ck', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
  ],
);

// --- Tasks -----------------------------------------------------------------

/**
 * The unit of work. Due is a wall-clock date and time in `business.time_zone`,
 * not an instant. Completion is independent of the section.
 */
export const task = tasks.table(
  'task',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    sectionId: uuid('section_id').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    assigneeEmployeeId: uuid('assignee_employee_id'),
    dueOn: date('due_on'),
    dueTime: time('due_time'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedByUserId: uuid('completed_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    recurrenceId: uuid('recurrence_id'),
    occursOn: date('occurs_on'),
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A section's tasks in order; also the lookup behind the section key.
    index('task_section_idx').on(t.sectionId, t.position),
    // A project's tasks by due date, for a week.
    index('task_project_due_idx').on(t.businessId, t.projectId, t.dueOn),
    // An assignee's open tasks by due date.
    index('task_assignee_open_idx')
      .on(t.businessId, t.assigneeEmployeeId, t.dueOn)
      .where(sql`${t.completedAt} is null`),
    unique('task_id_business_id_uq').on(t.id, t.businessId),
    // One task per recurrence and date, so a repeated or concurrent scan is harmless.
    unique('task_recurrence_occurs_on_uq').on(t.recurrenceId, t.occursOn),
    foreignKey({
      columns: [t.projectId, t.businessId],
      foreignColumns: [taskProject.id, taskProject.businessId],
      name: 'task_project_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.sectionId, t.projectId],
      foreignColumns: [taskSection.id, taskSection.projectId],
      name: 'task_section_fk',
    }),
    foreignKey({
      columns: [t.assigneeEmployeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'task_assignee_fk',
    }),
    // The migration narrows this to `SET NULL ("recurrence_id")`, which Drizzle
    // cannot express: nulling `business_id` too would break NOT NULL.
    foreignKey({
      columns: [t.recurrenceId, t.businessId],
      foreignColumns: [taskRecurrence.id, taskRecurrence.businessId],
      name: 'task_recurrence_fk',
    }).onDelete('set null'),
    check('task_title_ck', sql`char_length(trim(${t.title})) between 1 and 200`),
    check('task_notes_ck', sql`char_length(${t.notes}) <= 5000`),
    check('task_position_ck', sql`${t.position} >= 0`),
    check('task_due_time_ck', sql`${t.dueTime} is null or ${t.dueOn} is not null`),
    // A completer only with a completion. A completion may lose its completer,
    // as erasure takes the person's login off it (§3d.6).
    check(
      'task_completed_ck',
      sql`${t.completedByUserId} is null or ${t.completedAt} is not null`,
    ),
    // A task keeps `occurs_on` after its recurrence is deleted.
    check('task_occurrence_ck', sql`${t.recurrenceId} is null or ${t.occursOn} is not null`),
  ],
);

/** One level of checklist under a task; no assignee or due date of its own. */
export const taskChecklistItem = tasks.table(
  'checklist_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull(),
    text: text('text').notNull(),
    position: integer('position').notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }),
    doneByUserId: uuid('done_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    index('checklist_item_task_idx').on(t.businessId, t.taskId, t.position),
    unique('checklist_item_id_business_id_uq').on(t.id, t.businessId),
    foreignKey({
      columns: [t.taskId, t.businessId],
      foreignColumns: [task.id, task.businessId],
      name: 'checklist_item_task_fk',
    }).onDelete('cascade'),
    check('checklist_item_text_ck', sql`char_length(trim(${t.text})) between 1 and 200`),
    check('checklist_item_position_ck', sql`${t.position} >= 0`),
  ],
);

/**
 * A task's append-only feed of comments and changes. Free text lives only in a
 * comment's `body`; a change records the field and, for the structured ones,
 * before/after values, so erasure's name scrub reaches every text column.
 */
export const taskEvent = tasks.table(
  'task_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull(),
    kind: taskEventKind('kind').notNull(),
    /** Null for the system. */
    actorUserId: uuid('actor_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    body: text('body'),
    field: taskEventField('field'),
    before: jsonb('before'),
    after: jsonb('after'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('task_event_task_idx').on(t.businessId, t.taskId, t.createdAt),
    unique('task_event_id_business_id_uq').on(t.id, t.businessId),
    // The target of the attachment key that keeps a comment's file on its own task.
    unique('task_event_id_task_id_uq').on(t.id, t.taskId),
    foreignKey({
      columns: [t.taskId, t.businessId],
      foreignColumns: [task.id, task.businessId],
      name: 'task_event_task_fk',
    }).onDelete('cascade'),
    check(
      'task_event_kind_ck',
      sql`(${t.kind} = 'comment' and ${t.body} is not null and ${t.field} is null and ${t.before} is null and ${t.after} is null)
        or (${t.kind} = 'change' and ${t.body} is null and ${t.field} is not null)`,
    ),
    check('task_event_body_ck', sql`char_length(trim(${t.body})) between 1 and 2000`),
    // `::text`, because the migration that adds 'attachment' to the enum cannot
    // use the new value in the same transaction.
    check(
      'task_event_values_ck',
      sql`${t.field}::text in ('assignee', 'due', 'section', 'completed', 'attachment') or (${t.before} is null and ${t.after} is null)`,
    ),
  ],
);

/**
 * A file on a task, or on one of its comments (§3d.8, ADR 0065): an image
 * re-encoded as WebP, or a PDF as uploaded. A removed file keeps its row as a
 * tombstone without bytes, so the feed can still say what was there; erasure
 * also clears its name. The comment key `(event_id, task_id)` pins a comment's
 * file to the comment's own task.
 */
export const taskAttachment = tasks.table(
  'attachment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull(),
    eventId: uuid('event_id'),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    kind: text('kind', { enum: ['image', 'pdf'] }).notNull(),
    contentType: text('content_type').notNull(),
    name: text('name'),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256'),
    bytes: bytea('bytes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [
    index('attachment_task_idx').on(t.businessId, t.taskId),
    unique('attachment_id_business_id_uq').on(t.id, t.businessId),
    foreignKey({
      columns: [t.taskId, t.businessId],
      foreignColumns: [task.id, task.businessId],
      name: 'attachment_task_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.eventId, t.taskId],
      foreignColumns: [taskEvent.id, taskEvent.taskId],
      name: 'attachment_event_fk',
    }).onDelete('cascade'),
    // 1 MiB for a stored image, 5 MiB for a PDF.
    check(
      'attachment_kind_ck',
      sql`(${t.kind} = 'image' and ${t.contentType} = 'image/webp' and ${t.byteSize} between 1 and 1048576)
        or (${t.kind} = 'pdf' and ${t.contentType} = 'application/pdf' and ${t.byteSize} between 1 and 5242880)`,
    ),
    // A live file has its bytes, digest and name; a tombstone has neither bytes nor digest.
    check(
      'attachment_bytes_ck',
      sql`case when ${t.removedAt} is null
        then ${t.bytes} is not null and octet_length(${t.bytes}) = ${t.byteSize} and ${t.sha256} ~ '^[0-9a-f]{64}$' and ${t.name} is not null
        else ${t.bytes} is null and ${t.sha256} is null end`,
    ),
    check('attachment_name_ck', sql`char_length(trim(${t.name})) between 1 and 120`),
  ],
);

/** The claim that a person's due digest for a local date went out (§3d.5). */
export const taskDueDigest = tasks.table(
  'due_digest',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    localDate: date('local_date').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('due_digest_business_id_idx').on(t.businessId),
    unique('due_digest_id_business_id_uq').on(t.id, t.businessId),
    unique('due_digest_employee_date_uq').on(t.employeeId, t.localDate),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'due_digest_employee_fk',
    }).onDelete('cascade'),
  ],
);
