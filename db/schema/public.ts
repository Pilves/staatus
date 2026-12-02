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
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import {
  accessRole,
  moduleName,
  notificationChannelPreference,
  schedulingPreference,
} from './enums';

/**
 * Shared `public.*` entities (the project documentation §2.1). None of
 * these belong to a module. Every table except `business` and `user` is
 * tenant-scoped and carries `business_id` (RLS predicate — see migration for
 * policies).
 *
 * `business` is the tenant root and `user` is the global login identity; both
 * are intentionally NOT tenant-scoped and carry no RLS
 * (the project documentation §3.6: a user holds one access role *per
 * business*, so identity cannot live on a single business_id).
 */

// --- Tenant root -----------------------------------------------------------

export const business = pgTable(
  'business',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Global routing identity: a verified Stripe event resolves its tenant here.
    stripeCustomerId: text('stripe_customer_id').unique(),
    name: varchar('name', { length: 200 }).notNull(),
    subdomain: varchar('subdomain', { length: 63 }).notNull().unique(),
    logoUrl: text('logo_url'),
    // Hex accent colour, validated server-side against WCAG AA (§2.3).
    accentColor: varchar('accent_color', { length: 7 }),
    // Selects the labour-law rule set for the generator (§3.3, Decision Log).
    jurisdiction: varchar('jurisdiction', { length: 8 }).notNull().default('ET'),
    // IANA zone every local wall-clock time of this tenant is read in (ADR
    // 0033). Geography, not labour law: independent of `jurisdiction`. The
    // default is the backfill every tenant before 0054 ran on.
    timeZone: varchar('time_zone', { length: 64 }).notNull().default('Europe/Tallinn'),
    // Retention window the sweep anonymises past (§2.5). Floored at four weeks
    // by the database: the sweep turns this into a cutoff and erasure cannot be
    // undone, so `0` would anonymise every inactive employee on the next run.
    dataRetentionWeeks: integer('data_retention_weeks').notNull().default(156),
    // Owner-enabled operational Overview; venue count never enables it.
    overviewEnabled: boolean('overview_enabled').notNull().default(false),
    // The owner's "Not now" on the Overview's calendar card (scheduling.md §3.5).
    calendarPromptDismissedAt: timestamp('calendar_prompt_dismissed_at', { withTimezone: true }),
    // How calendar cells name a shift: `times`, `names_all_day` or
    // `names_in_slots`. Only read while the business has one location
    // (lib/owner/calendar-display.ts).
    calendarDisplay: varchar('calendar_display', { length: 16 }).notNull().default('times'),
    // Whether `employee.min_weekly_hours` / `max_weekly_hours` /
    // `desired_weekly_hours` count hours a week or a calendar month (ADR 0045,
    // lib/people/hours-basis.ts). The columns keep their names either way.
    hoursBasis: varchar('hours_basis', { length: 8 }).notNull().default('week'),
    // The break rule a new shift takes (ADR 0059): this many unpaid
    // minutes on a shift longer than `break_after_minutes`. 30 over six hours is
    // TLS §47's minimum; 0 minutes turns the default off.
    defaultBreakMinutes: smallint('default_break_minutes').notNull().default(30),
    breakAfterMinutes: smallint('break_after_minutes').notNull().default(360),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('business_data_retention_weeks_ck', sql`${t.dataRetentionWeeks} >= 4`),
    check('business_calendar_display_ck', sql`${t.calendarDisplay} in ('times', 'names_all_day', 'names_in_slots')`),
    check('business_hours_basis_ck', sql`${t.hoursBasis} in ('week', 'month')`),
    // The break is shorter than any shift it lands on.
    check('business_break_rule_ck', sql`${t.defaultBreakMinutes} between 0 and 240 and ${t.breakAfterMinutes} between 0 and 1440 and (${t.defaultBreakMinutes} = 0 or ${t.defaultBreakMinutes} < ${t.breakAfterMinutes})`),
  ],
);

// --- Demo requests from the public landing page ----------------------------
// Posted from the apex host by visitors, so there is no business and no RLS
// (like `business` and `user`). The founder reads these; nothing in the
// product depends on them.

// An account request from `/register`; the table keeps its demo-era
// name. Rows from before  have no contact name or desired subdomain.
export const demoRequest = pgTable('demo_request', {
  id: uuid('id').primaryKey().defaultRandom(),
  businessName: varchar('business_name', { length: 200 }).notNull(),
  email: varchar('email', { length: 320 }).notNull(),
  rosterSize: varchar('roster_size', { length: 8 }).notNull(),
  message: text('message'),
  locale: varchar('locale', { length: 2 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  contactName: varchar('contact_name', { length: 200 }),
  phone: varchar('phone', { length: 40 }),
  desiredSubdomain: varchar('desired_subdomain', { length: 63 }),
  status: text('status').notNull().default('new'),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  businessId: uuid('business_id').references(() => business.id, { onDelete: 'set null' }),
}, (t) => [
  check('demo_request_status_ck', sql`${t.status} in ('new', 'approved', 'declined')`),
]);

// Platform liveness, not tenant data: the worker stamps its row every minute
// and /api/health/worker reads it, both on the database clock.
export const workerHeartbeat = pgTable('worker_heartbeat', {
  name: varchar('name', { length: 32 }).primaryKey(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
});

// --- Global login identity -------------------------------------------------

export const user = pgTable('user', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 320 }).notNull().unique(),
  passwordHash: text('password_hash'),
  // Google account subject id (§2.4). Written the first time a Google sign-in
  // matches this account by verified email, or when an invitation is accepted
  // with Google (ADR 0063), which alone may create the account with it. SSO
  // never changes an email.
  googleSub: varchar('google_sub', { length: 255 }).unique(),
  isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
  // How this person wants to hear about their shifts (§3.7). Global like the
  // identity itself: one inbox per person, not one per business.
  notificationPreferences: jsonb('notification_preferences'),
  notificationChannel: notificationChannelPreference('notification_channel')
    .notNull()
    .default('web'),
  // Telegram chat this person's bot conversation runs in, set once by the
  // `/start` link flow. Null = not linked → notifications log 'pending_link'.
  telegramChatId: bigint('telegram_chat_id', { mode: 'number' }),
  // Minutes before a shift to remind the person: 60, 120, 720 or 1440; null is off.
  shiftReminderMinutes: integer('shift_reminder_minutes'),
  // Short-lived one-time link token; only the digest is stored, and both
  // columns are cleared the moment the token is spent.
  telegramLinkTokenHash: varchar('telegram_link_token_hash', { length: 64 }).unique(),
  telegramLinkExpiresAt: timestamp('telegram_link_expires_at', { withTimezone: true }),
  // When onboarding showed the privacy notice and the account acknowledged it
  // (§2.5 — Article 13 transparency, not consent; processing basis stays
  // legitimate interest). Null for accounts created before onboarding did this.
  privacyNoticeAcceptedAt: timestamp('privacy_notice_accepted_at', { withTimezone: true }),
  // Language a delivery job renders in (ADR 0015). A job has no request and so
  // no locale cookie; null means nobody chose, which reads as Estonian.
  locale: varchar('locale', { length: 5 }).default('et'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// --- Tenant-scoped shared entities -----------------------------------------

export const location = pgTable(
  'location',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 200 }).notNull(),
    // Google Calendar id for the shared team calendar (§3.5).
    gcalCalendarId: text('gcal_calendar_id'),
    // Null selects the default calendar month; integers retain custom week windows.
    accountingPeriodWeeks: integer('accounting_period_weeks'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('location_business_id_idx').on(t.businessId),
    // Target for the scheduling module's composite tenant foreign keys: a
    // module row may only reference a location of its own business.
    unique('location_id_business_id_uq').on(t.id, t.businessId),
  ],
);

/** Owner-selected payroll/phone-clock source, effective by location and local date. */
export const paidHoursSourceChange = pgTable('paid_hours_source', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull(),
  effectiveFrom: date('effective_from').notNull(),
  source: varchar('source', { length: 9 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.locationId, t.effectiveFrom] }),
  foreignKey({ columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId], name: 'paid_hours_source_location_fk' }).onDelete('cascade'),
  check('paid_hours_source_value_ck', sql`${t.source} in ('schedule', 'clock-ins')`),
]);

export const employee = pgTable(
  'employee',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    // Personal fields — anonymised to '[deleted]' on GDPR erasure (§2.5).
    firstName: varchar('first_name', { length: 100 }).notNull(),
    lastName: varchar('last_name', { length: 100 }).notNull(),
    email: varchar('email', { length: 320 }),
    phone: varchar('phone', { length: 40 }),
    dateOfBirth: text('date_of_birth'),
    isMinor: boolean('is_minor').notNull().default(false),
    // Still subject to compulsory education, which decides which minors
    // bracket the generator applies (§3.3 "Minors").
    compulsoryEducation: boolean('compulsory_education').notNull().default(false),
    // Google account for Calendar guests, distinct from login email (§3.2).
    gcalEmail: text('gcal_email'),
    // Read a week or a calendar month by `business.hours_basis` (ADR 0045).
    minWeeklyHours: integer('min_weekly_hours'),
    maxWeeklyHours: integer('max_weekly_hours'),
    // TLS §52(2): this employee's contract has summed working time (tööaja
    // summeerimine) agreed, so the generator may apply the reduced 36 h weekly
    // rest minimum instead of the standard 48 h when the accounting-period
    // average still reaches 48 h (§3.3, `modules/scheduling/rules/weekly-rest.ts`).
    // Owner-set, defaults to false — the standard 48 h stays the safe default.
    summedWorkingTime: boolean('summed_working_time').notNull().default(false),
    // Hours the employee would like, set by the employee in the portal, a week
    // or a month by the business's `hours_basis`. A taste the generator sorts
    // by, clamped to the owner's min/max (ADR 0019).
    desiredWeeklyHours: integer('desired_weekly_hours'),
    // Hourly rate in euros, owner-only (payroll.md §2). Superseded by the dated
    // rates in `scheduling.pay_rate` (ADR 0044): migration 0070 copied it there
    // and nothing reads or writes it since; it stays for the rollback path.
    payRate: numeric('pay_rate', { precision: 8, scale: 2 }),
    // Agreed working time (TLS §43), the overtime threshold in the payroll
    // export: a week's, or a calendar month's by `business.hours_basis` (ADR
    // 0045). Null = not recorded, and overtime is then left blank.
    contractWeeklyHours: numeric('contract_weekly_hours', { precision: 4, scale: 1 }),
    // How the generator should shape this person's weeks, set by the employee
    // in the portal. A tiebreaker, never a filter (ADR 0017).
    schedulingPreference: schedulingPreference('scheduling_preference')
      .notNull()
      .default('balanced'),
    // How Google Calendar is used for this person, chosen by the employee:
    // `own` invites `gcal_email` to their own shifts, `team` gives it reader
    // access on each of their locations' team calendars (§3.5).
    calendarMode: text('calendar_mode', { enum: ['off', 'own', 'team'] }).notNull().default('off'),
    // The owner's pick from the fixed palette in `lib/people/person-color.ts`;
    // null draws shifts as before. Not personal data: erasure keeps it.
    color: text('color'),
    // Owner-set (ADR 0048): an open-shift claim the approver's checks
    // find nothing against is approved at once. Not personal data, and an
    // erased person cannot claim, so erasure leaves it alone like `color`.
    claimsWithoutApproval: boolean('claims_without_approval').notNull().default(false),
    // Hash of the PIN this person types on a kiosk (attendance §3b.4); null
    // until one is set. Never returned to a client, cleared on erasure.
    kioskPinHash: text('kiosk_pin_hash'),
    // Optional link to a login identity; null after a worked-then-left person's
    // login is revoked, history retained (§2.1).
    userId: uuid('user_id').references(() => user.id, { onDelete: 'set null' }),
    // Set when GDPR erasure is fulfilled (§2.5). The row stays for history; an
    // erased person is no longer schedulable, invitable or editable.
    erasedAt: timestamp('erased_at', { withTimezone: true }),
    // The first local day the person no longer works here (ADR 0061): from it
    // they have no access to this business and are nobody's to schedule.
    // Null until marked, and again once brought back.
    leftOn: date('left_on'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('employee_business_id_idx').on(t.businessId),
    index('employee_user_id_idx').on(t.userId),
    unique('employee_id_business_id_uq').on(t.id, t.businessId),
    check(
      'employee_desired_weekly_hours_ck',
      sql`${t.desiredWeeklyHours} is null or ${t.desiredWeeklyHours} between 1 and 744`,
    ),
    check('employee_calendar_mode_ck', sql`${t.calendarMode} in ('off', 'own', 'team')`),
    check(
      'employee_color_ck',
      sql`${t.color} is null or ${t.color} in ('red', 'orange', 'yellow', 'green', 'mint', 'cyan', 'blue', 'lavender', 'purple', 'pink', 'grey')`,
    ),
    check('employee_pay_rate_ck', sql`${t.payRate} is null or ${t.payRate} >= 0`),
    check(
      'employee_contract_weekly_hours_ck',
      sql`${t.contractWeeklyHours} is null or (${t.contractWeeklyHours} > 0 and ${t.contractWeeklyHours} <= 174)`,
    ),
  ],
);

export const role = pgTable(
  'role',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    // Business-wide Schedule order; ties fall back to the role name.
    position: integer('position').notNull().default(0),
    // Hourly rate in euros for anyone working a shift of this role without a
    // rate of their own (ADR 0038). Superseded by the dated rates in
    // `scheduling.pay_rate` (ADR 0044) like `employee.pay_rate`; kept, unread.
    payRate: numeric('pay_rate', { precision: 8, scale: 2 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('role_pay_rate_ck', sql`${t.payRate} is null or ${t.payRate} >= 0`),
    index('role_business_id_idx').on(t.businessId),
    uniqueIndex('role_business_id_name_uq').on(t.businessId, t.name),
    unique('role_id_business_id_uq').on(t.id, t.businessId),
  ],
);

// Role ↔ Location: where a role is worked. No rows means every location of
// the business, including ones added later, so a role starts available
// everywhere. The composite keys keep both ends inside the role's business.
export const roleLocation = pgTable(
  'role_location',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id').notNull(),
    locationId: uuid('location_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.locationId] }),
    index('role_location_business_id_idx').on(t.businessId),
    foreignKey({ name: 'role_location_role_fk', columns: [t.roleId, t.businessId], foreignColumns: [role.id, role.businessId] }).onDelete('cascade'),
    foreignKey({ name: 'role_location_location_fk', columns: [t.locationId, t.businessId], foreignColumns: [location.id, location.businessId] }).onDelete('cascade'),
  ],
).enableRLS();

// One access role per user per business (§3.6). Tenant-scoped → RLS.
export const membership = pgTable(
  'membership',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    role: accessRole('role').notNull().default('employee'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.businessId] }),
    index('membership_business_id_idx').on(t.businessId),
  ],
);

// Location Manager scope (§3.6) — owners bypass this, implicit all-locations.
export const userLocations = pgTable(
  'user_locations',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.locationId] }),
    index('user_locations_business_id_idx').on(t.businessId),
  ],
);

/**
 * One change of someone's access to a business: their role and
 * managed locations before and after, who made it and when. Append-only: the
 * app role may insert and read, nothing else (`scripts/grant-public.sql`).
 *
 * The subject is the person record (`employee_id`), or the login itself for
 * someone People lists without one (`user_id`), never both. Erasure
 * severs a person record from its login (§2.5), so a row naming both would tie
 * the anonymised record back to the account. For the same reason a person
 * changing their own access leaves `changed_by_user_id` null.
 */
export const accessChange = pgTable(
  'access_change',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id'),
    userId: uuid('user_id').references(() => user.id, { onDelete: 'cascade' }),
    // No cascade: deleting an author would take records about other people.
    changedByUserId: uuid('changed_by_user_id').references(() => user.id),
    previousRole: accessRole('previous_role').notNull(),
    // Null: the access was removed.
    role: accessRole('role'),
    previousLocationIds: uuid('previous_location_ids').array().notNull(),
    locationIds: uuid('location_ids').array().notNull(),
    // The moment of the write, not the transaction's start: changes to one
    // person queue on `lockAccess`, so this orders them as they were applied.
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    foreignKey({ name: 'access_change_employee_fk', columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId] })
      .onDelete('cascade'),
    index('access_change_employee_idx').on(t.businessId, t.employeeId),
    check('access_change_subject_ck', sql`(${t.employeeId} is null) <> (${t.userId} is null)`),
  ],
);

// Employee ↔ Location, many-to-many (§3.2).
export const employeeLocation = pgTable(
  'employee_location',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employee.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.employeeId, t.locationId] }),
    index('employee_location_business_id_idx').on(t.businessId),
  ],
);

// Employee ↔ Role, many-to-many (§3.2).
export const employeeRole = pgTable(
  'employee_role',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employee.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => role.id, { onDelete: 'cascade' }),
    // An explicit main role must be a role the person holds; no flag means
    // use the first held role in the business's role order.
    isMain: boolean('is_main').notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.employeeId, t.roleId] }),
    index('employee_role_business_id_idx').on(t.businessId),
    uniqueIndex('employee_role_one_main_uq').on(t.businessId, t.employeeId).where(sql`${t.isMain}`),
  ],
);

// Modules enabled per tenant (§2.1). Tenant-scoped → RLS.
export const businessModules = pgTable(
  'business_modules',
  {
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    moduleName: moduleName('module_name').notNull(),
    enabledAt: timestamp('enabled_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Null is a grant with no end; a past value is no grant at all (ADR 0032).
    validUntil: timestamp('valid_until', { withTimezone: true }),
    kind: text('kind').notNull().default('complimentary'),
    // Owner reminders already queued for this end date; a new end date clears them.
    reminded7dAt: timestamp('reminded_7d_at', { withTimezone: true }),
    reminded1dAt: timestamp('reminded_1d_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.businessId, t.moduleName] }),
    check('business_modules_kind_ck', sql`${t.kind} in ('complimentary', 'trial')`),
    // A trial always ends; only a complimentary grant may be open-ended.
    check('business_modules_trial_end_ck', sql`${t.kind} <> 'trial' or ${t.validUntil} is not null`),
  ],
);

// Initial ownership is tenant-scoped; a replacement gets a new id so queued work cannot revive it.
export const ownerInvitation = pgTable('owner_invitation', {
  id: uuid('id').primaryKey().defaultRandom(),
  businessId: uuid('business_id')
    .notNull()
    .unique()
    .references(() => business.id, { onDelete: 'cascade' }),
  email: varchar('email', { length: 320 }).notNull(),
  requestedByUserId: uuid('requested_by_user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).unique(),
});

// A platform admin's pending change of an owner's login email (ADR 0052). Tenant-scoped like
// the invitation; `user_id` is unique across tenants, so an account never has two live links.
// The token is minted by the delivery job, and confirming deletes the row.
export const ownerEmailChange = pgTable(
  'owner_email_change',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().unique(),
    email: varchar('email', { length: 320 }).notNull(),
    requestedByUserId: uuid('requested_by_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).unique(),
    // Wrong passwords at confirmation; the fifth spends the link.
    failedAttempts: integer('failed_attempts').notNull().default(0),
  },
  (t) => [
    foreignKey({
      name: 'owner_email_change_membership_fk',
      columns: [t.userId, t.businessId],
      foreignColumns: [membership.userId, membership.businessId],
    }).onDelete('cascade'),
    index('owner_email_change_business_id_idx').on(t.businessId),
  ],
);

// Invite by link (ADR 0060): one link per business, the token's digest only. Resetting
// replaces the row's digest; turning it off deletes the row.
export const joinLink = pgTable('join_link', {
  businessId: uuid('business_id')
    .primaryKey()
    .references(() => business.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

// Someone who asked to join through the link (ADR 0060): a request the owner approves or
// declines, never a person or an account. Approving creates the employee and mails the
// ordinary invitation, then deletes the row; one request per address per business.
export const joinRequest = pgTable(
  'join_request',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    firstName: varchar('first_name', { length: 100 }).notNull(),
    lastName: varchar('last_name', { length: 100 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    // The language the invitation is mailed in once approved.
    locale: varchar('locale', { length: 2 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('join_request_business_id_email_unique').on(t.businessId, t.email),
  ],
);

/** Postgres `bytea`; no drizzle builtin exists (ADR 0012). */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * The tenant's white-label logo (§2.3), stored as bytes rather than in object
 * storage — ADR 0012. One row per business, replaced on every upload.
 * Tenant-scoped → RLS. `sha256` is the digest of `bytes`; its prefix is the
 * last path segment of `business.logo_url`, which is what makes the serving
 * route safe to cache immutably.
 */
export const businessLogo = pgTable('business_logo', {
  businessId: uuid('business_id')
    .primaryKey()
    .references(() => business.id, { onDelete: 'cascade' }),
  contentType: varchar('content_type', { length: 32 }).notNull(),
  bytes: bytea('bytes').notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** One bounded, normalized portrait per employee; private delivery (ADR 0043). */
export const employeePhoto = pgTable('employee_photo', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull(),
  contentType: varchar('content_type', { length: 32 }).notNull(),
  bytes: bytea('bytes').notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.businessId, t.employeeId] }),
  foreignKey({ name: 'employee_photo_employee_tenant_fk', columns: [t.employeeId, t.businessId], foreignColumns: [employee.id, employee.businessId] }).onDelete('cascade'),
  check('employee_photo_size_ck', sql`octet_length(${t.bytes}) between 1 and 524288`),
  check('employee_photo_type_ck', sql`${t.contentType} = 'image/png'`),
  check('employee_photo_sha256_ck', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
]).enableRLS();
