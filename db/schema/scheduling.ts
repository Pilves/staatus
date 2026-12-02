import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { business, employee, location, role, user } from './public';

/**
 * Scheduling module tables (the project documentation §3.2). Modules
 * own their own Postgres schema and never join another module's tables;
 * `public.*` holds the shared entities this module is allowed to reference
 * (AGENTS.md "Module isolation").
 *
 * Every table here is tenant-scoped: `business_id NOT NULL`, indexed, with
 * ENABLE + FORCE ROW LEVEL SECURITY and the `tenant_isolation` policy appended
 * to the migration by hand — drizzle-kit does not emit policies.
 *
 * Every reference to a tenant-scoped row is a COMPOSITE foreign key
 * `(x_id, business_id) → (id, business_id)`. Foreign key validation bypasses
 * RLS, so a single-column reference would let a row point at another tenant's
 * location, employee or period while its own `business_id` passed the policy.
 * References to `public.user` stay single-column: identity is global.
 */
export const scheduling = pgSchema('scheduling');

/** Postgres `tstzrange`; no drizzle builtin exists (§3.2 "Shift"). */
const tstzrange = customType<{ data: string; driverData: string }>({
  dataType: () => 'tstzrange',
});

// --- Enums -----------------------------------------------------------------

/**
 * Doubles as the generator's concurrency lock (§3.4). `superseded` is the
 * retired published version of a range: publishing a newer version retires the
 * old one instead of editing it, which §3.1 forbids.
 */
export const periodStatus = scheduling.enum('period_status', [
  'idle',
  'generating',
  'draft',
  'published',
  'superseded',
]);

/** v1 enforces `hard`; `soft` only scores candidates (§3.2 "Availability"). */
export const availabilityKind = scheduling.enum('availability_kind', [
  'hard',
  'soft',
]);

export const leaveType = scheduling.enum('leave_type', [
  'holiday',
  'sick',
  'unpaid',
  'other',
]);

export const leaveStatus = scheduling.enum('leave_status', [
  'pending',
  'approved',
  'declined',
]);

/**
 * Three parties, so three stages before a decision: `pending` waits on the
 * colleague the shift is offered to, `accepted` waits on the manager (§3.8,
 * §4.4 "Status progression visible to both parties at each step"). A request
 * nobody has accepted is never in the approval queue — approving one would put
 * a shift on somebody who never agreed to it.
 */
export const swapStatus = scheduling.enum('swap_status', [
  'pending',
  'accepted',
  'approved',
  'declined',
  'cancelled',
]);

/** Channel-agnostic: adding email needs no migration (§3.7). */
export const notificationChannel = scheduling.enum('notification_channel', [
  'email',
  'in_app',
  'telegram',
  'push',
]);

/**
 * Delivery outcome of one log row (ADR 0015). An in-app row is `sent` the
 * moment it is written; an external-channel row is `queued` until the provider
 * answers, then `sent` or `failed`. `pending_link` is terminal — linking a
 * channel later does not replay what was missed.
 */
export const notificationStatus = scheduling.enum('notification_status', [
  'sent',
  'failed',
  'pending_link',
  'queued',
]);

export const calendarSyncStatus = scheduling.enum('calendar_sync_status', [
  'pending',
  'synced',
  'failed',
]);

/** Per-period sync lock (§3.5 "Concurrency"). */
export const calendarSyncJobStatus = scheduling.enum('calendar_sync_job_status', [
  'idle',
  'running',
  'failed',
]);

// --- Periods, shifts, assignments ------------------------------------------

export const schedulePeriod = scheduling.table(
  'schedule_period',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    status: periodStatus('status').notNull().default('idle'),
    // A regeneration is a parallel draft, never an in-place edit of the
    // published period it will replace (§3.1 step 2).
    previousVersionId: uuid('previous_version_id'),
    version: integer('version').notNull().default(1),
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    // Set when this version's notify job ran; a version superseded first keeps null (§3.7).
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('schedule_period_business_id_idx').on(t.businessId),
    index('schedule_period_location_id_idx').on(t.locationId),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'schedule_period_location_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.previousVersionId, t.businessId],
      foreignColumns: [t.id, t.businessId],
      name: 'schedule_period_previous_version_fk',
    }).onDelete('cascade'),
    unique('schedule_period_id_business_id_uq').on(t.id, t.businessId),
    // One lock target per location, date range and version: two generation
    // runs must contend for the same row, not create a second one (§3.4).
    uniqueIndex('schedule_period_lock_target_uq').on(
      t.businessId,
      t.locationId,
      t.startDate,
      t.endDate,
      t.version,
    ),
    check('schedule_period_dates_ck', sql`${t.endDate} >= ${t.startDate}`),
  ],
);

export const shift = scheduling.table(
  'shift',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    periodId: uuid('period_id').notNull(),
    locationId: uuid('location_id').notNull(),
    roleId: uuid('role_id').notNull(),
    // Range arithmetic belongs in Postgres, not application date math (§3.4).
    timeRange: tstzrange('time_range').notNull(),
    // The generator never overwrites a manual override (§3.2).
    isManualOverride: boolean('is_manual_override').notNull().default(false),
    // For whoever works it, and nobody else. Not a shift change (§3.1).
    note: text('note'),
    // The same shift in every version: a new shift draws its own,
    // and the next-version copy, the override copy, restore, undo and a cut carry it.
    // Only its change history reads it; review still matches by slot (§3.1).
    lineageId: uuid('lineage_id').notNull().defaultRandom(),
    // Planned unpaid break in minutes (ADR 0059). A new shift takes the
    // business's rule (`server/shift-break.ts`); a copy keeps its own. Zero is
    // what every shift before the column had.
    breakMinutes: smallint('break_minutes').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('shift_break_minutes_ck', sql`${t.breakMinutes} between 0 and 240`),
    index('shift_business_id_idx').on(t.businessId),
    index('shift_period_id_idx').on(t.periodId),
    index('shift_time_range_idx').using('gist', t.timeRange),
    foreignKey({
      columns: [t.periodId, t.businessId],
      foreignColumns: [schedulePeriod.id, schedulePeriod.businessId],
      name: 'shift_period_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'shift_location_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.roleId, t.businessId],
      foreignColumns: [role.id, role.businessId],
      name: 'shift_role_fk',
    }).onDelete('restrict'),
    unique('shift_id_business_id_uq').on(t.id, t.businessId),
    check('shift_note_ck', sql`char_length(trim(${t.note})) between 1 and 500`),
  ],
);

/**
 * Separate from `shift` so a swap is a reassignment, not a delete-and-recreate
 * (§3.2). A shift with no row here is an open shift.
 *
 * Migration 0008 adds two trigger-maintained columns drizzle does not model —
 * `period_id` and `time_range`, copied from the shift — so the
 * `shift_assignment_no_overlap` exclusion constraint can refuse to book one
 * person twice at the same time inside one period. Writers never set
 * them; a writer that could forget would make the constraint meaningless.
 */
export const shiftAssignment = scheduling.table(
  'shift_assignment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    shiftId: uuid('shift_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // When the shift reminder went out; copied to the next version so a republish never repeats it.
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
  },
  (t) => [
    index('shift_assignment_business_id_idx').on(t.businessId),
    index('shift_assignment_employee_id_idx').on(t.employeeId),
    uniqueIndex('shift_assignment_shift_id_uq').on(t.shiftId),
    foreignKey({
      columns: [t.shiftId, t.businessId],
      foreignColumns: [shift.id, shift.businessId],
      name: 'shift_assignment_shift_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'shift_assignment_employee_fk',
    }).onDelete('cascade'),
  ],
);

/**
 * Why the last generation run left a shift without an employee (ADR 0010).
 *
 * Unfilled-ness itself is not stored. A shift with no `shift_assignment` row is
 * unfilled, and a stored copy of that fact would start lying the moment a
 * manager filled the shift by hand. What only the run knows is *why*, so that is
 * all a row here carries: the per-filter rejection counts of §3.4, one column
 * each, frozen alongside `UnfilledReasons` in the generator's `types.ts`.
 *
 * A row's presence means the last run could not fill that shift. All zeros means
 * no filter rejected anybody, which is how a manual override the run never
 * considered reads (§3.2). Review joins these onto the shifts that currently
 * have no assignment, so a row left behind by a later manual fill is never read.
 */
export const unfilledShift = scheduling.table(
  'unfilled_shift',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    // One row per shift, so the shift is the key; the run replaces the set.
    shiftId: uuid('shift_id').primaryKey(),
    eligibility: integer('eligibility').notNull().default(0),
    availability: integer('availability').notNull().default(0),
    minor: integer('minor').notNull().default(0),
    dailyRest: integer('daily_rest').notNull().default(0),
    weeklyRest: integer('weekly_rest').notNull().default(0),
    nightWork: integer('night_work').notNull().default(0),
    maxHours: integer('max_hours').notNull().default(0),
  },
  (t) => [
    index('unfilled_shift_business_id_idx').on(t.businessId),
    foreignKey({
      columns: [t.shiftId, t.businessId],
      foreignColumns: [shift.id, shift.businessId],
      name: 'unfilled_shift_shift_fk',
    }).onDelete('cascade'),
  ],
);

// --- Leave and availability ------------------------------------------------

export const leaveRequest = scheduling.table(
  'leave_request',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    type: leaveType('type').notNull(),
    status: leaveStatus('status').notNull().default('pending'),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    // Null for a whole-day request; set for a partial-day one (§3.2).
    startTime: time('start_time'),
    endTime: time('end_time'),
    note: text('note'),
    decidedByUserId: uuid('decided_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('leave_request_business_id_idx').on(t.businessId),
    index('leave_request_employee_id_idx').on(t.employeeId),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'leave_request_employee_fk',
    }).onDelete('cascade'),
    unique('leave_request_id_business_id_uq').on(t.id, t.businessId),
    check('leave_request_dates_ck', sql`${t.endDate} >= ${t.startDate}`),
  ],
);

/** Recurring weekly availability (§3.2 "Availability"). */
export const availabilityTemplate = scheduling.table(
  'availability_template',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    // ISO-8601 weekday: 1 = Monday … 7 = Sunday.
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    kind: availabilityKind('kind').notNull().default('hard'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('availability_template_business_id_idx').on(t.businessId),
    index('availability_template_employee_id_idx').on(t.employeeId),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'availability_template_employee_fk',
    }).onDelete('cascade'),
    check('availability_template_weekday_ck', sql`${t.weekday} between 1 and 7`),
  ],
);

/** Employee-owned recurring weekday choices, independent of owner windows. */
export const weekdayPreference = scheduling.table('weekday_preference', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull(),
  weekday: smallint('weekday').notNull(),
  choice: text('choice').notNull(),
}, t => [
  primaryKey({ columns: [t.employeeId, t.weekday] }),
  index('weekday_preference_business_id_idx').on(t.businessId),
  foreignKey({ columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'weekday_preference_employee_fk' }).onDelete('cascade'),
  check('weekday_preference_weekday_ck', sql`${t.weekday} between 1 and 7`),
  check('weekday_preference_choice_ck', sql`${t.choice} in ('want', 'cannot')`),
]);

/**
 * Date-specific override of the weekly template. Approving leave creates one
 * and links it explicitly, so cancelling the approval can remove it (§3.2).
 */
export const availabilityException = scheduling.table(
  'availability_exception',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    exceptionDate: date('exception_date').notNull(),
    // false = unavailable all day; true with a window = available then only.
    isAvailable: boolean('is_available').notNull().default(false),
    startTime: time('start_time'),
    endTime: time('end_time'),
    kind: availabilityKind('kind').notNull().default('hard'),
    leaveRequestId: uuid('leave_request_id'),
    // A whole-day "unavailable" the employee entered in the portal (§3.8). Only
    // these can the employee clear again; owner- and leave-made rows stay put.
    setByEmployee: boolean('set_by_employee').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('availability_exception_business_id_idx').on(t.businessId),
    index('availability_exception_employee_id_idx').on(t.employeeId),
    index('availability_exception_leave_request_id_idx').on(t.leaveRequestId),
    // One employee-set day off per date, so a double tap is one row.
    uniqueIndex('availability_exception_day_off_uq')
      .on(t.employeeId, t.exceptionDate)
      .where(sql`${t.setByEmployee}`),
    // An owner-entered exception is one fact: the same date, answer, window and
    // kind saved again (a retry, a replay) is one row, not two. Different
    // windows on one date stay separate rows; the rule layer reads them all.
    // Whole-day rows have null times, which a unique index would treat as
    // distinct, hence the coalesce.
    uniqueIndex('availability_exception_owner_uq')
      .on(t.employeeId, t.exceptionDate, t.isAvailable, t.kind,
        sql`coalesce(${t.startTime}, '00:00'::time)`, sql`coalesce(${t.endTime}, '00:00'::time)`)
      .where(sql`${t.leaveRequestId} is null and not ${t.setByEmployee}`),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'availability_exception_employee_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.leaveRequestId, t.businessId],
      foreignColumns: [leaveRequest.id, leaveRequest.businessId],
      name: 'availability_exception_leave_request_fk',
    }).onDelete('cascade'),
  ],
);

// --- Demand configuration --------------------------------------------------

/** Demand is a data edit, never a code change (§3.2 "Staffing targets"). */
export const staffingTarget = scheduling.table(
  'staffing_target',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id').notNull(),
    roleId: uuid('role_id').notNull(),
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    headcount: integer('headcount').notNull(),
    // Both null = the standing target; set = a seasonal override window.
    effectiveFrom: date('effective_from'),
    effectiveTo: date('effective_to'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('staffing_target_business_id_idx').on(t.businessId),
    index('staffing_target_location_id_idx').on(t.locationId),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'staffing_target_location_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.roleId, t.businessId],
      foreignColumns: [role.id, role.businessId],
      name: 'staffing_target_role_fk',
    }).onDelete('cascade'),
    check('staffing_target_weekday_ck', sql`${t.weekday} between 1 and 7`),
    check('staffing_target_headcount_ck', sql`${t.headcount} > 0`),
    // The materialiser turns this window into a `tstzrange` per date, which
    // throws on a lower bound above its upper one. `saveStaffingTarget` has
    // always rejected it; the database says so too, so no row can exist that
    // fails a generation run for the whole location.
    check('staffing_target_times_ck', sql`${t.endTime} > ${t.startTime}`),
    check(
      'staffing_target_dates_ck',
      sql`${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
  ],
);

/** A date-specific replacement for one recurring staffing window. Zero removes its demand. */
export const staffingDayOverride = scheduling.table('staffing_day_override', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull(),
  date: date('date').notNull(),
  roleId: uuid('role_id').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  headcount: integer('headcount').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.locationId, t.date, t.roleId, t.startTime, t.endTime] }),
  foreignKey({ columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId], name: 'staffing_day_override_location_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.roleId, t.businessId], foreignColumns: [role.id, role.businessId], name: 'staffing_day_override_role_fk' }).onDelete('cascade'),
  check('staffing_day_override_headcount_ck', sql`${t.headcount} between 0 and 999`),
  check('staffing_day_override_times_ck', sql`${t.endTime} > ${t.startTime}`),
]);

// --- Certifications --------------------------------------------------------

/** What someone is authorised to do — not their job function (§3.2). */
export const certification = scheduling.table(
  'certification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('certification_business_id_idx').on(t.businessId),
    uniqueIndex('certification_business_id_name_uq').on(t.businessId, t.name),
    unique('certification_id_business_id_uq').on(t.id, t.businessId),
  ],
);

export const employeeCertification = scheduling.table(
  'employee_certification',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    certificationId: uuid('certification_id').notNull(),
    issuedDate: date('issued_date').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.employeeId, t.certificationId] }),
    index('employee_certification_business_id_idx').on(t.businessId),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'employee_certification_employee_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.certificationId, t.businessId],
      foreignColumns: [certification.id, certification.businessId],
      name: 'employee_certification_certification_fk',
    }).onDelete('cascade'),
  ],
);

// --- Swaps -----------------------------------------------------------------

/**
 * Not active until a manager approves (§3.2). `target_employee_id` null = the
 * shift is offered to any eligible colleague.
 */
export const shiftSwapRequest = scheduling.table(
  'shift_swap_request',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    shiftId: uuid('shift_id').notNull(),
    requestedByEmployeeId: uuid('requested_by_employee_id').notNull(),
    targetEmployeeId: uuid('target_employee_id'),
    // Set when the two employees trade shifts rather than hand one over.
    targetShiftId: uuid('target_shift_id'),
    status: swapStatus('status').notNull().default('pending'),
    note: text('note'),
    decidedByUserId: uuid('decided_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    // A trusted employee's claim approved by the claim itself (ADR 0048);
    // `decided_by_user_id` is then null because no manager decided.
    autoApproved: boolean('auto_approved').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('shift_swap_request_business_id_idx').on(t.businessId),
    index('shift_swap_request_shift_id_idx').on(t.shiftId),
    foreignKey({
      columns: [t.shiftId, t.businessId],
      foreignColumns: [shift.id, shift.businessId],
      name: 'shift_swap_request_shift_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.targetShiftId, t.businessId],
      foreignColumns: [shift.id, shift.businessId],
      name: 'shift_swap_request_target_shift_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.requestedByEmployeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'shift_swap_request_requested_by_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.targetEmployeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'shift_swap_request_target_employee_fk',
    }).onDelete('cascade'),
  ],
);

// --- Ask to cover ------------------------------------------------------------

/**
 * A manager's Ask to cover (ADR 0068). `pending` waits on the person
 * asked, `accepted` on the manager; only `confirmed` put anybody on a shift,
 * and that write went to the next version's draft, never this row's published
 * shift. An undecided row past `expires_at` reads as `expired`; the writers
 * stamp it so when they meet it.
 */
export const coverRequestStatus = scheduling.enum('cover_request_status', [
  'pending',
  'accepted',
  'declined',
  'withdrawn',
  'expired',
  'confirmed',
]);

/**
 * One person asked to cover one open shift of a published schedule. No free
 * text: nothing here needs scrubbing on erasure, which withdraws the undecided
 * ones (§2.5). `expires_at` is never later than the shift's start.
 */
export const coverRequest = scheduling.table(
  'cover_request',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    shiftId: uuid('shift_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    status: coverRequestStatus('status').notNull().default('pending'),
    requestedByUserId: uuid('requested_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    decidedByUserId: uuid('decided_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('cover_request_business_id_idx').on(t.businessId),
    index('cover_request_shift_id_idx').on(t.shiftId),
    index('cover_request_employee_id_idx').on(t.employeeId),
    // One undecided ask per person per shift; several people may be asked at once.
    uniqueIndex('cover_request_undecided_uq').on(t.shiftId, t.employeeId)
      .where(sql`${t.status} in ('pending', 'accepted')`),
    check('cover_request_expiry_ck', sql`${t.expiresAt} > ${t.createdAt}`),
    foreignKey({
      columns: [t.shiftId, t.businessId],
      foreignColumns: [shift.id, shift.businessId],
      name: 'cover_request_shift_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'cover_request_employee_fk',
    }).onDelete('cascade'),
  ],
);

// --- Calendar sync ---------------------------------------------------------

/**
 * Source of truth for what exists on Google Calendar. Without it a resync must
 * delete-and-recreate every event, which notifies every guest (§3.5).
 */
export const calendarSync = scheduling.table(
  'calendar_sync',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    shiftId: uuid('shift_id').notNull(),
    gcalCalendarId: text('gcal_calendar_id').notNull(),
    gcalEventId: text('gcal_event_id'),
    // The `colorId` last sent; null when Staatus has not coloured the event.
    gcalColorId: text('gcal_color_id'),
    syncStatus: calendarSyncStatus('sync_status').notNull().default('pending'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('calendar_sync_business_id_idx').on(t.businessId),
    uniqueIndex('calendar_sync_shift_id_uq').on(t.shiftId),
    foreignKey({
      columns: [t.shiftId, t.businessId],
      foreignColumns: [shift.id, shift.businessId],
      name: 'calendar_sync_shift_fk',
    }).onDelete('cascade'),
  ],
);

/** One row per period; its `sync_status` is the lock (§3.5 "Concurrency"). */
export const calendarSyncJob = scheduling.table(
  'calendar_sync_job',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    periodId: uuid('period_id').notNull(),
    syncStatus: calendarSyncJobStatus('sync_status').notNull().default('idle'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('calendar_sync_job_business_id_idx').on(t.businessId),
    uniqueIndex('calendar_sync_job_period_id_uq').on(t.periodId),
    foreignKey({
      columns: [t.periodId, t.businessId],
      foreignColumns: [schedulePeriod.id, schedulePeriod.businessId],
      name: 'calendar_sync_job_period_fk',
    }).onDelete('cascade'),
  ],
);

// --- Notifications ---------------------------------------------------------

/** Written before delivery is attempted; delivery is a pg-boss job (§3.7). */
export const notificationLog = scheduling.table(
  'notification_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    // Global identity, so this reference stays single-column.
    recipientUserId: uuid('recipient_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    eventType: varchar('event_type', { length: 100 }).notNull(),
    payload: jsonb('payload').notNull().default({}),
    channel: notificationChannel('channel').notNull(),
    // 'pending_link' = no Telegram account linked; never silently dropped.
    status: notificationStatus('status').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('notification_log_business_id_idx').on(t.businessId),
    index('notification_log_recipient_user_id_idx').on(t.recipientUserId),
  ],
);

/**
 * One browser's Web Push subscription for one person in one tenant.
 * A device token, not a business record: erasure and the retention sweep
 * delete it, and a 404/410 from the push service deletes it too. The same
 * endpoint enabled by a second person on a shared device moves to them.
 */
export const pushSubscription = scheduling.table(
  'push_subscription',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
  },
  (t) => [
    index('push_subscription_business_id_user_id_idx').on(t.businessId, t.userId),
    unique('push_subscription_business_id_endpoint_uq').on(t.businessId, t.endpoint),
  ],
);

/** A private .ics link one employee minted (ADR 0031); only the token's sha256 is kept. */
export const calendarFeed = scheduling.table(
  'calendar_feed',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employee.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
  },
  (t) => [
    index('calendar_feed_business_id_employee_id_idx').on(t.businessId, t.employeeId),
    unique('calendar_feed_token_hash_uq').on(t.tokenHash),
  ],
);

/**
 * A business's pay policy (ADR 0035, payroll.md §3c.3): the supplement
 * percentages, the night window and the holidays that do not count. No row,
 * or a row saved under another jurisdiction, means the jurisdiction's
 * defaults (`server/payroll/pay-policy.ts`). Owner-only like `pay_rate`.
 */
export const payPolicy = scheduling.table(
  'pay_policy',
  {
    businessId: uuid('business_id')
      .primaryKey()
      .references(() => business.id, { onDelete: 'cascade' }),
    jurisdiction: varchar('jurisdiction', { length: 8 }).notNull(),
    nightPercent: numeric('night_percent', { precision: 5, scale: 2 }).notNull(),
    holidayPercent: numeric('holiday_percent', { precision: 5, scale: 2 }).notNull(),
    overtimePercent: numeric('overtime_percent', { precision: 5, scale: 2 }).notNull(),
    nightStartMinute: smallint('night_start_minute').notNull(),
    nightEndMinute: smallint('night_end_minute').notNull(),
    excludedHolidays: text('excluded_holidays').array().notNull().default(sql`'{}'::text[]`),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('pay_policy_percent_ck', sql`${t.nightPercent} >= 0 and ${t.holidayPercent} >= 0 and ${t.overtimePercent} >= 0`),
    check(
      'pay_policy_night_ck',
      sql`${t.nightStartMinute} between 0 and 1439 and ${t.nightEndMinute} between 0 and 1439 and ${t.nightStartMinute} <> ${t.nightEndMinute}`,
    ),
  ],
);

// --- GDPR ------------------------------------------------------------------

/**
 * Legal record of erasure requests (§2.5). The employee row is anonymised, not
 * deleted; the 25-day alert is measured from `requested_at`.
 */
export const gdprErasureRequests = scheduling.table(
  'gdpr_erasure_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    fulfilledAt: timestamp('fulfilled_at', { withTimezone: true }),
    requestedByUserId: uuid('requested_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    // Set only while `fulfilled_at` is null: withdrawing a mistakenly-filed
    // request cancels it, it never reverses a fulfilment. The row is kept for
    // audit (§2.5 "hard deletion is not used"), mirroring `requested_by_user_id`.
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnByUserId: uuid('withdrawn_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    index('gdpr_erasure_requests_business_id_idx').on(t.businessId),
    // One live record per person, open or fulfilled: Article 17 is one request
    // about one subject, and the 25-day alert runs from its `requested_at`. A
    // withdrawn request is cancelled, so it stays in the log without holding
    // that slot and the person can be requested again (`0082`).
    uniqueIndex('gdpr_erasure_requests_employee_id_live_uq').on(t.employeeId).where(sql`${t.withdrawnAt} is null`),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'gdpr_erasure_requests_employee_fk',
    }).onDelete('cascade'),
  ],
);

// --- Employee access -------------------------------------------------------

/**
 * Invitation that turns an employee record into someone who can sign in
 * (§3.6, §3.8). Mirrors `public.owner_invitation`: the token is minted by the
 * delivery job and only its digest is stored here, so a row that was created
 * but never delivered carries no usable token.
 *
 * Unlike the owner's, the row is retained after it is used: `accepted_at` and
 * `revoked_at` are what say an invitation is spent, and the partial unique
 * index is what keeps a second live one from existing beside it. The retention
 * sweep deletes the spent rows (§2.5).
 */
export const employeeInvitation = scheduling.table(
  'employee_invitation',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    // Copied from the employee when the invitation is created, because the
    // address the link was sent to is what the acceptance matches an account
    // against — a later edit of `employee.email` must not move the target.
    email: varchar('email', { length: 320 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).unique(),
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('employee_invitation_business_id_idx').on(t.businessId),
    // One live invitation per employee. Spent rows are excluded so the history
    // of revoked and accepted ones can sit beside the current one.
    uniqueIndex('employee_invitation_pending_uq')
      .on(t.businessId, t.employeeId)
      .where(sql`accepted_at is null and revoked_at is null`),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'employee_invitation_employee_fk',
    }).onDelete('cascade'),
  ],
);

// One owner-authorized Google account per tenant. Tokens never leave server code.
export const googleCalendarConnection = scheduling.table('google_calendar_connection', {
  businessId: uuid('business_id').primaryKey().references(() => business.id, { onDelete: 'cascade' }),
  googleSub: text('google_sub').notNull(),
  googleEmail: text('google_email').notNull(),
  refreshTokenEncrypted: text('refresh_token_encrypted'),
  status: text('status').notNull().default('connected'),
  connectedByUserId: uuid('connected_by_user_id').references(() => user.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check('google_calendar_connection_status_ck', sql`${t.status} in ('connected', 'reconnect_required', 'disconnected')`)]);

// Retained on disconnect so a managed calendar can never fall back to legacy credentials.
export const googleCalendarLocation = scheduling.table('google_calendar_location', {
  businessId: uuid('business_id').notNull().references(() => googleCalendarConnection.businessId, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull(),
  calendarId: text('calendar_id'),
  status: text('status').notNull().default('queued'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.locationId] }),
  unique('google_calendar_location_calendar_uq').on(t.businessId, t.calendarId),
  foreignKey({ columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId], name: 'google_calendar_location_location_fk' }).onDelete('cascade'),
  check('google_calendar_location_status_ck', sql`${t.status} in ('queued', 'creating', 'ready', 'failed', 'uncertain')`),
]);

// One private work calendar per employee; retained when disconnected for safe revocation.
export const googleCalendarEmployee = scheduling.table('google_calendar_employee', {
  businessId: uuid('business_id').notNull().references(() => googleCalendarConnection.businessId, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull(),
  calendarId: text('calendar_id'),
  grantedEmail: text('granted_email'),
  status: text('status').notNull().default('queued'),
  syncStatus: text('sync_status').notNull().default('idle'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.employeeId] }),
  unique('google_calendar_employee_calendar_uq').on(t.businessId, t.calendarId),
  foreignKey({ columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'google_calendar_employee_employee_fk' }).onDelete('cascade'),
  check('google_calendar_employee_status_ck', sql`${t.status} in ('queued','creating','ready','failed','uncertain')`),
  check('google_calendar_employee_sync_ck', sql`${t.syncStatus} in ('idle','running','failed')`),
]);
export const employeeCalendarEvent = scheduling.table('employee_calendar_event', {
  businessId: uuid('business_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  slot: text('slot').notNull(),
  eventId: text('event_id').notNull(),
  fingerprint: text('fingerprint').notNull(),
  colorId: text('color_id'),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.employeeId, t.slot] }),
  foreignKey({ columns: [t.businessId, t.employeeId], foreignColumns: [googleCalendarEmployee.businessId, googleCalendarEmployee.employeeId], name: 'employee_calendar_event_calendar_fk' }).onDelete('cascade'),
]);

/** Owner scheduling preferences; mentor edges run from learner to experienced colleague. */
export const employeePairRule = scheduling.table('employee_pair_rule', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull(),
  otherEmployeeId: uuid('other_employee_id').notNull(),
  kind: text('kind').notNull().$type<'avoid' | 'mentor'>(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.employeeId, t.otherEmployeeId, t.kind] }),
  foreignKey({ columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'employee_pair_rule_employee_fk' }),
  foreignKey({ columns: [t.otherEmployeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'employee_pair_rule_other_fk' }),
  check('employee_pair_rule_kind_check', sql`${t.kind} in ('avoid', 'mentor')`),
  check('employee_pair_rule_distinct_check', sql`${t.employeeId} <> ${t.otherEmployeeId}`),
  check('employee_pair_rule_order_check', sql`${t.kind} <> 'avoid' or ${t.employeeId} < ${t.otherEmployeeId}`),
]);

// --- Payroll: net pay estimate (ADR 0034) ----------------------------------

/**
 * One employee's tax circumstances for the net pay estimate, owner-only like
 * `pay_rate`. `settings` is validated by the jurisdiction's own schema
 * (`modules/scheduling/server/payroll/net/`), because the fields differ per
 * country.
 */
export const employeeTaxProfile = scheduling.table('employee_tax_profile', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull(),
  jurisdiction: varchar('jurisdiction', { length: 8 }).notNull(),
  settings: jsonb('settings').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.employeeId] }),
  foreignKey({ columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'employee_tax_profile_employee_fk' }).onDelete('cascade'),
]);

/** The owner's switch for the net pay estimate; no row means off. */
export const netPaySetting = scheduling.table('net_pay_setting', {
  businessId: uuid('business_id').primaryKey().references(() => business.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});


/** Audited, month-specific scheduling cap approvals; revoked rows retain the decision. */
export const employeeHoursAllowance = scheduling.table('employee_hours_allowance', {
  id: uuid('id').primaryKey().defaultRandom(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull(),
  month: date('month').notNull(),
  maxHours: numeric('max_hours', { precision: 7, scale: 2 }).notNull(),
  reason: text('reason').notNull(),
  approvedByUserId: uuid('approved_by_user_id').notNull().references(() => user.id),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  revokedByUserId: uuid('revoked_by_user_id').references(() => user.id),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [
  foreignKey({ columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'employee_hours_allowance_employee_fk' }),
  uniqueIndex('employee_hours_allowance_active_uq').on(t.businessId, t.employeeId, t.month).where(sql`${t.revokedAt} is null`),
  check('employee_hours_allowance_month_check', sql`extract(day from ${t.month}) = 1`),
  check('employee_hours_allowance_hours_check', sql`${t.maxHours} > 0 and ${t.maxHours} <= 744`),
  check('employee_hours_allowance_reason_check', sql`length(trim(${t.reason})) between 1 and 500`),
  check('employee_hours_allowance_revocation_check', sql`(${t.revokedAt} is null) = (${t.revokedByUserId} is null)`),
]);

/**
 * One location's accounting period as payroll reads it (payroll.md §3c.4b,
 * ADR 0041): keyed by its dates, not by a schedule period, so a republished
 * version over the same window keeps its state. `exported_at` is the first
 * CSV download; a closed period refuses every time entry correction inside
 * it until the owner reopens it. A null `closed_by_user_id` on a closed row is
 * the migration's backfill of periods that had already ended.
 */
export const payrollPeriod = scheduling.table('payroll_period', {
  paidHoursSources: jsonb('paid_hours_sources').$type<Record<string, 'schedule' | 'clock-ins'>>(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull(),
  periodFrom: date('period_from').notNull(),
  periodTo: date('period_to').notNull(),
  exportedAt: timestamp('exported_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedByUserId: uuid('closed_by_user_id').references(() => user.id),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.locationId, t.periodFrom, t.periodTo] }),
  foreignKey({ columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId], name: 'payroll_period_location_fk' }).onDelete('cascade'),
  check('payroll_period_dates_ck', sql`${t.periodFrom} <= ${t.periodTo}`),
  check('payroll_period_closed_by_ck', sql`${t.closedByUserId} is null or ${t.closedAt} is not null`),
]);

/**
 * The hourly rates in force over time (payroll.md §3c.2, ADR 0044): one row
 * per rate change, dated by the tenant-calendar day it applies from. A row
 * names a role (the rate of that role), a person (their override for every
 * role) or both (their override for that one role); the latest row on or
 * before the day a piece of work starts is the one it is paid at, so a
 * change never reprices work already done. A null `rate` ends the rate at
 * that level from that day. Owner-only like the `pay_rate` columns it
 * supersedes, which stay for the rollback path and are no longer read.
 */
export const payRate = scheduling.table('pay_rate', {
  id: uuid('id').primaryKey().defaultRandom(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id'),
  roleId: uuid('role_id'),
  rate: numeric('rate', { precision: 8, scale: 2 }),
  /** `hour`: euros an hour; `month`: a monthly salary, set on a person for every role only (ADR 0046). */
  per: text('per').notNull().default('hour'),
  effectiveFrom: date('effective_from').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('pay_rate_business_id_idx').on(t.businessId),
  unique('pay_rate_key_uq').on(t.businessId, t.employeeId, t.roleId, t.effectiveFrom).nullsNotDistinct(),
  foreignKey({ columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId], name: 'pay_rate_employee_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.roleId, t.businessId], foreignColumns: [role.id, role.businessId], name: 'pay_rate_role_fk' }).onDelete('restrict'),
  check('pay_rate_subject_ck', sql`${t.employeeId} is not null or ${t.roleId} is not null`),
  check('pay_rate_rate_ck', sql`${t.rate} is null or ${t.rate} >= 0`),
  check('pay_rate_per_ck', sql`${t.per} = 'hour' or (${t.per} = 'month' and ${t.employeeId} is not null and ${t.roleId} is null)`),
]);

/** Internal venue/day notes; deliberately independent of schedule versions and publication. */
export const calendarDayNote = scheduling.table('calendar_day_note', {
  id: uuid('id').notNull(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull(),
  date: date('date').notNull(),
  body: text('body').notNull(),
  authorUserId: uuid('author_user_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.businessId, t.id] }),
  index('calendar_day_note_day_idx').on(t.businessId, t.locationId, t.date),
  foreignKey({ columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId], name: 'calendar_day_note_location_fk' }).onDelete('cascade'),
  check('calendar_day_note_body_ck', sql`char_length(trim(${t.body})) between 1 and 2000`),
]);

/**
 * One message a manager sent the team. `audience` is who it reaches,
 * resolved when the job runs rather than when the row is written; `sent_at` is
 * the delivery guard and `cancelled_at` the only way a scheduled send stops.
 * A monthly message carries its day and wall-clock minute; each send
 * writes the next one's row, so a series has one unsent row at a time.
 * `preset_start`/`preset_end` are the days-off dates its text names, moved
 * forward at each send.
 */
export type MessageAudience = ({ kind: 'all' } | { kind: 'location' | 'role'; id: string }) & {
  /** A location manager's scope when they wrote it; absent for an owner. */
  locationIds?: string[];
};
export const managerMessage = scheduling.table('manager_message', {
  id: uuid('id').notNull(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  authorUserId: uuid('author_user_id').references(() => user.id, { onDelete: 'set null' }),
  audience: jsonb('audience').$type<MessageAudience>().notNull(),
  text: text('text').notNull(),
  sendAt: timestamp('send_at', { withTimezone: true }).notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  recipientCount: integer('recipient_count'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  repeatDay: smallint('repeat_day'),
  repeatMinute: smallint('repeat_minute'),
  presetStart: date('preset_start'),
  presetEnd: date('preset_end'),
}, t => [
  primaryKey({ columns: [t.businessId, t.id] }),
  index('manager_message_send_at_idx').on(t.businessId, t.sendAt),
  check('manager_message_text_ck', sql`char_length(trim(${t.text})) between 1 and 500`),
  check('manager_message_repeat_ck', sql`(${t.repeatDay} is null and ${t.repeatMinute} is null) or (${t.repeatDay} between 1 and 31 and ${t.repeatMinute} between 0 and 1439)`),
  check('manager_message_preset_ck', sql`(${t.presetStart} is null) = (${t.presetEnd} is null)`),
]);

/** Short-lived, server-authored draft edit history; never trusted from a client. */
export const calendarHistory = scheduling.table('calendar_history', {
  id: uuid('id').primaryKey().defaultRandom(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  steps: jsonb('steps').notNull(),
  // Before/after day overrides for an atomic calendar edit (older history has none).
  needs: jsonb('needs'),
  applied: boolean('applied').notNull().default(true),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('calendar_history_business_id_idx').on(t.businessId)]);

export const shiftChangeKinds = ['create', 'assign', 'reassign', 'unassign', 'retime', 'break', 'remove', 'restore', 'publish', 'discard', 'auto_assign'] as const;
export type ShiftChangeKind = (typeof shiftChangeKinds)[number];

/**
 * Who changed a shift and when: one row per change a draft write,
 * publish, discard, generator run or swap or claim decision made to it
 * (`auto_assign` for an automatic approval, which has no author), keyed by the shift's `lineage_id` so its
 * history reads across versions. Append-only: the app role holds INSERT and
 * SELECT and nothing else (`scripts/grant-scheduling.sql`). People are named by
 * id only, so an erased holder or author reads as the anonymised person and
 * the row stays (§2.5); an author with a person record here is stored as that
 * record, anyone else as their login. Shift and person ids carry no foreign
 * key: the history outlives a removed shift, and must neither cascade away
 * nor block a removal. The identity id orders rows one transaction wrote.
 */
export const shiftChange = scheduling.table('shift_change', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull(),
  lineageId: uuid('lineage_id').notNull(),
  shiftId: uuid('shift_id').notNull(),
  kind: text('kind', { enum: shiftChangeKinds }).notNull(),
  actorUserId: uuid('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
  actorEmployeeId: uuid('actor_employee_id'),
  /** The holder after the change; for a removal or discard, the holder it had. */
  employeeId: uuid('employee_id'),
  /** The holder before a reassignment or unassignment. */
  previousEmployeeId: uuid('previous_employee_id'),
  /** The times after the change; for a removal or discard, the times it had. */
  timeRange: tstzrange('time_range').notNull(),
  /** The times before a retime. */
  previousTimeRange: tstzrange('previous_time_range'),
  /** A `break` row's planned break after and before the change, in minutes. */
  breakMinutes: smallint('break_minutes'),
  previousBreakMinutes: smallint('previous_break_minutes'),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('shift_change_business_id_idx').on(t.businessId),
  index('shift_change_lineage_idx').on(t.businessId, t.lineageId),
  foreignKey({ columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId], name: 'shift_change_location_fk' }).onDelete('cascade'),
  check('shift_change_kind_ck', sql`${t.kind} in ('create', 'assign', 'reassign', 'unassign', 'retime', 'break', 'remove', 'restore', 'publish', 'discard', 'auto_assign')`),
]);
