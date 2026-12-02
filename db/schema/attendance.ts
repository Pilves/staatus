import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { business, employee, location, user } from './public';

/**
 * Time and attendance module tables (, `docs/design/time-and-attendance.md`
 * §1). Its own Postgres schema, like scheduling: modules never join another
 * module's tables (AGENTS.md "Module isolation").
 *
 * Every table here is tenant-scoped: `business_id NOT NULL`, indexed, with
 * ENABLE + FORCE ROW LEVEL SECURITY and the `tenant_isolation` policy appended
 * to the migration by hand — drizzle-kit does not emit policies.
 *
 * Every reference to a tenant-scoped row is a COMPOSITE foreign key
 * `(x_id, business_id) → (id, business_id)` (ADR 0003): foreign key validation
 * bypasses RLS, so a single-column reference would let a row point at another
 * tenant's employee or location while its own `business_id` passed the policy.
 * References to `public.user` stay single-column: identity is global.
 */
export const attendance = pgSchema('attendance');

// --- Enums -----------------------------------------------------------------

/** Whether a scheduled shift was matched at clock-in. */
export const entryKind = attendance.enum('entry_kind', [
  'scheduled',
  'unscheduled',
]);

/** `voided` keeps the row; a correction row records who voided it and why. */
export const entryStatus = attendance.enum('entry_status', [
  'open',
  'closed',
  'voided',
]);

/** `auto_close` is the only system-written kind, hence its null author. */
export const correctionKind = attendance.enum('correction_kind', [
  'create',
  'edit',
  'void',
  'auto_close',
]);

// --- Entries ---------------------------------------------------------------

export const timeEntry = attendance.table(
  'time_entry',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    // From the shift when scheduled, chosen by the employee when not.
    locationId: uuid('location_id').notNull(),
    kind: entryKind('kind').notNull(),
    status: entryStatus('status').notNull().default('open'),
    /**
     * Snapshot of `scheduling.shift.id` and deliberately NOT a foreign key:
     * attendance may not reference another module's tables, and publishing a
     * new version of a period supersedes its shifts. The scheduled window is
     * copied alongside it so variance stays computable after that happens.
     */
    shiftId: uuid('shift_id'),
    scheduledStartAt: timestamp('scheduled_start_at', { withTimezone: true }),
    scheduledEndAt: timestamp('scheduled_end_at', { withTimezone: true }),
    clockedInAt: timestamp('clocked_in_at', { withTimezone: true }).notNull(),
    clockedOutAt: timestamp('clocked_out_at', { withTimezone: true }),
    /** Employee free text; anonymised on erasure, never hard-deleted. */
    note: text('note'),
    // The employee's own user for a self clock-in, the manager's for an entry
    // they created by hand.
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('time_entry_business_id_idx').on(t.businessId),
    index('time_entry_employee_day_idx').on(
      t.businessId,
      t.employeeId,
      t.clockedInAt,
    ),
    index('time_entry_location_day_idx').on(
      t.businessId,
      t.locationId,
      t.clockedInAt,
    ),
    index('time_entry_shift_id_idx')
      .on(t.shiftId)
      .where(sql`${t.shiftId} is not null`),
    /**
     * The database backstop for "you are already clocked in". Partial, because
     * a closed entry per shift is normal — a break is a clock-out followed by a
     * clock-in on the same shift — and only one entry may be open at a time.
     * `employee_id` alone is enough: employee ids are uuids, never reused
     * across tenants.
     */
    uniqueIndex('time_entry_one_open_uq')
      .on(t.employeeId)
      .where(sql`${t.status} = 'open'`),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'time_entry_employee_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'time_entry_location_fk',
    }).onDelete('cascade'),
    unique('time_entry_id_business_id_uq').on(t.id, t.businessId),
    check(
      'time_entry_clocked_out_after_in_ck',
      sql`${t.clockedOutAt} is null or ${t.clockedOutAt} > ${t.clockedInAt}`,
    ),
    // `open` and "no clock-out" are the same fact; storing both is only safe
    // while nothing can set one without the other.
    check(
      'time_entry_open_clock_out_ck',
      sql`(${t.status} = 'open') = (${t.clockedOutAt} is null)`,
    ),
    // Per column rather than "both null", so a scheduled entry cannot keep
    // half a snapshot.
    check(
      'time_entry_scheduled_snapshot_ck',
      sql`(${t.scheduledStartAt} is null) = (${t.kind} = 'unscheduled') and (${t.scheduledEndAt} is null) = (${t.kind} = 'unscheduled')`,
    ),
  ],
);

/**
 * Append-only audit of every manager action on an entry, plus the system
 * auto-close. No application path updates or deletes a row here; the before/
 * after pairs are what makes a corrected entry explainable months later.
 */
export const timeEntryCorrection = attendance.table(
  'time_entry_correction',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    timeEntryId: uuid('time_entry_id').notNull(),
    kind: correctionKind('kind').notNull(),
    /** Null only for `auto_close`, which no user performs. */
    correctedByUserId: uuid('corrected_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    /** Why; anonymised on erasure like `time_entry.note`. */
    reason: text('reason').notNull(),
    beforeClockedInAt: timestamp('before_clocked_in_at', { withTimezone: true }),
    beforeClockedOutAt: timestamp('before_clocked_out_at', {
      withTimezone: true,
    }),
    afterClockedInAt: timestamp('after_clocked_in_at', { withTimezone: true }),
    afterClockedOutAt: timestamp('after_clocked_out_at', { withTimezone: true }),
    beforeStatus: entryStatus('before_status'),
    afterStatus: entryStatus('after_status'),
    correctedAt: timestamp('corrected_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('time_entry_correction_business_id_idx').on(t.businessId),
    index('time_entry_correction_time_entry_id_idx').on(t.timeEntryId),
    foreignKey({
      columns: [t.timeEntryId, t.businessId],
      foreignColumns: [timeEntry.id, timeEntry.businessId],
      name: 'time_entry_correction_entry_fk',
    }).onDelete('cascade'),
    check(
      'time_entry_correction_author_ck',
      sql`${t.correctedByUserId} is not null or ${t.kind} = 'auto_close'`,
    ),
  ],
);

// --- Kiosk devices -----------------------------------------------------------

/**
 * One tablet at the door of one location. The device holds a random
 * token in a long-lived httpOnly cookie; only its sha256 digest is stored, so
 * a read of this table cannot impersonate a device. Revocation keeps the row
 * (the kiosk then says it was disconnected) rather than deleting it.
 */
export const kioskDevice = attendance.table(
  'kiosk_device',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('kiosk_device_business_id_idx').on(t.businessId),
    index('kiosk_device_location_idx').on(t.businessId, t.locationId),
    unique('kiosk_device_token_hash_uq').on(t.tokenHash),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'kiosk_device_location_fk',
    }).onDelete('cascade'),
  ],
);

// --- Tip pools -------------------------------------------------------------

/** Kitchen, or every other member of staff ("saal"). Ticked per pool, never inferred from a role. */
export const tipGroup = attendance.enum('tip_group', ['kitchen', 'staff']);

/**
 * One saved tip calculation for one location and an inclusive range of
 * business-calendar dates (attendance spec §3b.7). A snapshot: the
 * allocation rows below keep the minutes and cents worked out when it was
 * saved, so a later attendance correction never changes it. "Saved", never
 * "paid": paying out happens outside Staatus.
 */
export const tipPool = attendance.table(
  'tip_pool',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    totalCents: integer('total_cents').notNull(),
    /** Kitchen's share in hundredths of a percent: 2000 is 20 %. Staff get the rest. */
    kitchenBasisPoints: integer('kitchen_basis_points').notNull(),
    /** The browser's key for one save: a retried request returns this pool instead of a second one. */
    idempotencyKey: uuid('idempotency_key').notNull(),
    /**
     * sha256 of the calculation the key saved; a repeat of the key with a
     * different calculation is refused rather than answered with this pool.
     */
    fingerprint: text('fingerprint').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('tip_pool_business_id_idx').on(t.businessId),
    index('tip_pool_location_created_idx').on(t.businessId, t.locationId, t.createdAt),
    unique('tip_pool_idempotency_uq').on(t.businessId, t.idempotencyKey),
    unique('tip_pool_id_business_id_uq').on(t.id, t.businessId),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'tip_pool_location_fk',
    }).onDelete('cascade'),
    check('tip_pool_total_ck', sql`${t.totalCents} between 1 and 10000000`),
    check('tip_pool_kitchen_ck', sql`${t.kitchenBasisPoints} between 0 and 10000`),
    check('tip_pool_fingerprint_ck', sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`),
    check('tip_pool_period_ck', sql`${t.periodFrom} <= ${t.periodTo} and ${t.periodTo} - ${t.periodFrom} < 62`),
  ],
);

/** One person's share of one pool, as calculated when it was saved. */
export const tipAllocation = attendance.table(
  'tip_allocation',
  {
    poolId: uuid('pool_id').notNull(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    tipGroup: tipGroup('tip_group').notNull(),
    workedMinutes: integer('worked_minutes').notNull(),
    amountCents: integer('amount_cents').notNull(),
  },
  (t) => [
    primaryKey({ name: 'tip_allocation_pk', columns: [t.poolId, t.employeeId] }),
    index('tip_allocation_business_id_idx').on(t.businessId),
    index('tip_allocation_employee_idx').on(t.businessId, t.employeeId),
    foreignKey({
      columns: [t.poolId, t.businessId],
      foreignColumns: [tipPool.id, tipPool.businessId],
      name: 'tip_allocation_pool_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'tip_allocation_employee_fk',
    }).onDelete('cascade'),
    check('tip_allocation_minutes_ck', sql`${t.workedMinutes} >= 0`),
    check('tip_allocation_amount_ck', sql`${t.amountCents} >= 0`),
  ],
);

// --- Clock reminders ---------------------------------------------

/** Which forgotten clock a reminder was about. */
export const clockReminderKind = attendance.enum('clock_reminder_kind', [
  'clock_in',
  'clock_out',
]);

/**
 * One row per clock reminder sent: the persisted "already reminded" that a
 * rerun, a worker restart or a second worker finds (ADR 0057). The shift is
 * named by its holder and the scheduled instant the reminder is about — its
 * start for `clock_in`, its end for `clock_out` — rather than by its id: ids do
 * not survive a next version, and attendance cannot stamp scheduling's rows as
 * the shift reminder does. The primary key leads with `business_id`, so it is
 * also the tenant index.
 */
export const clockReminder = attendance.table(
  'clock_reminder',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    kind: clockReminderKind('kind').notNull(),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'clock_reminder_pk', columns: [t.businessId, t.employeeId, t.kind, t.scheduledAt] }),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'clock_reminder_employee_fk',
    }).onDelete('cascade'),
  ],
);

// --- Manager alerts ----------------------------------------------

/**
 * What a manager alert is about. The first, third and fourth are reasons the
 * day view's "needs attention" already computes (`components/attention.ts`);
 * the other two are the day view's "corrected" and "edited by employee" marks.
 */
export const alertKind = attendance.enum('alert_kind', [
  'no_clock_in',
  'auto_closed',
  'time_differs',
  'unscheduled',
  'employee_edit',
]);

/**
 * One location's manager alert switches. No row means the defaults,
 * which are the column defaults: the owner's 2026-10-27 decision puts a missed
 * clock-in after 15 minutes and an auto-closed entry on, the rest off. The
 * owner sets any location's, a location manager their own.
 */
export const alertSetting = attendance.table(
  'alert_setting',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id').notNull(),
    noClockIn: boolean('no_clock_in').notNull().default(true),
    noClockInMinutes: integer('no_clock_in_minutes').notNull().default(15),
    autoClosed: boolean('auto_closed').notNull().default(true),
    timeDiffers: boolean('time_differs').notNull().default(false),
    timeDiffersMinutes: integer('time_differs_minutes').notNull().default(15),
    unscheduled: boolean('unscheduled').notNull().default(false),
    employeeEdit: boolean('employee_edit').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'alert_setting_pk', columns: [t.businessId, t.locationId] }),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'alert_setting_location_fk',
    }).onDelete('cascade'),
    check('alert_setting_no_clock_in_minutes_ck', sql`${t.noClockInMinutes} between 5 and 240`),
    check('alert_setting_time_differs_minutes_ck', sql`${t.timeDiffersMinutes} between 15 and 240`),
  ],
);

/**
 * One row per manager alert sent: the persisted "already told" (ADR 0057)
 * that makes each alert go out once per attendance day — the employee, the
 * location and the tenant-local date the day view lists it under — whatever
 * reruns, restarts or second workers follow. The primary key leads with
 * `business_id`, so it is also the tenant index.
 */
export const alertSent = attendance.table(
  'alert_sent',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id').notNull(),
    locationId: uuid('location_id').notNull(),
    date: date('date').notNull(),
    kind: alertKind('kind').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'alert_sent_pk', columns: [t.businessId, t.employeeId, t.locationId, t.date, t.kind] }),
    foreignKey({
      columns: [t.employeeId, t.businessId],
      foreignColumns: [employee.id, employee.businessId],
      name: 'alert_sent_employee_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.locationId, t.businessId],
      foreignColumns: [location.id, location.businessId],
      name: 'alert_sent_location_fk',
    }).onDelete('cascade'),
  ],
);
