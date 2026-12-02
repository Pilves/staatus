import { z } from 'zod';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { coverRequest, employee, notificationLog, shift, shiftSwapRequest } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { uuidPattern } from '../people/input';
import { personName } from '../people/person-name';
import { employeeAccess, type EmployeeAccessError } from '@/lib/auth/employee-access';
import { locationScopeSql, tenantStaffAccess, type TenantStaffAccess } from '@/lib/auth/tenant-access';
import { tenantTimeZone } from '../../modules/scheduling/server/attendance-read';
import { brokenRuleIds, type PrecheckResult } from '../../modules/scheduling/rules/precheck';
import type { OwnerRequest } from '../auth/owner-access';
import type { PublishEvent } from '../../modules/scheduling/server/notifications/publish-notify';
import { coverEvents, type CoverEvent } from '../../modules/scheduling/server/notifications/cover-notify';

/**
 * The in-app bell for the employee portal (§3.7 "In-app"), and the updates in
 * the owner and manager header bell, read by one function.
 *
 * The employee gate is `employeeAccess`, so the portal has one answer
 * to "who is this?"; the staff gate is `tenantStaffAccess`, since an owner or
 * manager needs no employee record. Every statement runs inside
 * `withTenantContext`: a person may hold an identity in two tenants, and only
 * the rows written to their login for the tenant whose host they are on are
 * theirs to see here.
 */

/** Newest first; the bell is a recent list, not an archive. */
const PAGE_SIZE = 50;

export type InboxItem = {
  id: string;
  event: InboxEvent;
  locationName: string;
  startDate: string;
  endDate: string;
  createdAt: string;
  read: boolean;
  /** First view, retained for the inbox highlight after the read refresh. */
  readAt: string | null;
  /** Telegram was chosen but never linked, so this one stayed in the app. */
  pendingLink: boolean;
  /** Its channel gave up on it — pg-boss ran out of retries (ADR 0015). */
  failed: boolean;
  /** The shift a swap event is about; the schedule events name a range instead. */
  shiftId: string | null;
  /** A manager message's own words; empty for every other event. */
  text: string;
  /**
   * The attendance day a manager alert is about, so the bell links
   * to it. The payload names the employee by id, never by name: the name is
   * read here, so an erased person reads as anonymised. Null for other events.
   */
  attendance: { employeeId: string; locationId: string; date: string; name: string } | null;
  /**
   * Who took the shift, on a manager's copy of an automatic approval (ADR
   * 0055, 0058): read from the request here, never from the payload, so an
   * erased taker reads as anonymised; `offer` when a colleague's offer was
   * given to them rather than claimed, and the rules a claim broke (ADR 0064).
   * Null for other rows and in the employee bell.
   */
  taken: { name: string; offer: boolean; warnings: PrecheckResult[] } | null;
  /** The period of the shift a staff update names, for its schedule link; null in the employee bell. */
  shiftPeriodId: string | null;
  /**
   * Who answered an ask to cover, on a manager's copy: read from the
   * request here, as `taken` is, so an erased person reads as anonymised.
   */
  person: string | null;
};

/** `timeZone` is the tenant's: `createdAt` is formatted in it, never in the server's. */
export type Inbox = { items: InboxItem[]; unread: number; timeZone: string };

/**
 * The schedule events, plus a swap or claim a new version closed (§3.1 "Next
 * version"): the request vanishes from the Swaps page with its shift, so the
 * bell is the only place in the app that says what happened to it.
 */
type InboxEvent = PublishEvent | AttendanceAlertEvent | 'shift_reminder' | 'clock_in_reminder' | 'clock_out_reminder' | 'manager_message' | 'swap_closed' | 'swap_requested' | 'swap_open_posted' | 'swap_accepted' | 'swap_approved' | 'swap_assigned' | 'swap_declined' | 'swap_withdrawn' | 'leave_requested' | 'leave_approved' | 'leave_declined' | CoverEvent;

/** Manager attendance alerts, written by attendance through `notifyUsers`. */
const attendanceAlertEvents = ['attendance_no_clock_in', 'attendance_auto_closed', 'attendance_time_differs', 'attendance_unscheduled', 'attendance_employee_edit'] as const;
export type AttendanceAlertEvent = typeof attendanceAlertEvents[number];
export const isAttendanceAlert = (event: string): event is AttendanceAlertEvent => (attendanceAlertEvents as readonly string[]).includes(event);

/** Chosen in the statement, so rows the bell never shows (a channel test, an erasure notice) cannot fill its page. */
const inboxEvents: readonly InboxEvent[] = [
  'schedule_published', 'schedule_changed', 'schedule_cancelled', ...attendanceAlertEvents,
  'shift_reminder', 'clock_in_reminder', 'clock_out_reminder', 'manager_message', 'swap_closed', 'swap_requested', 'swap_open_posted',
  'swap_accepted', 'swap_approved', 'swap_assigned', 'swap_declined', 'swap_withdrawn', 'leave_requested', 'leave_approved', 'leave_declined',
  ...coverEvents,
];

function readPayload(payload: unknown): { locationName: string; startDate: string; endDate: string; shiftId: string | null; text: string } {
  const fields = (payload ?? {}) as Record<string, unknown>;
  return {
    shiftId: typeof fields.shiftId === 'string' ? fields.shiftId : null,
    // A manager message is its own words; every other event names a place and a range.
    text: typeof fields.text === 'string' ? fields.text : '',
    locationName: typeof fields.locationName === 'string' ? fields.locationName : '',
    // A swap payload names one `date`; it is both ends of the range.
    startDate: typeof fields.startDate === 'string' ? fields.startDate : typeof fields.date === 'string' ? fields.date : '',
    endDate: typeof fields.endDate === 'string' ? fields.endDate : typeof fields.date === 'string' ? fields.date : '',
  };
}

/**
 * The approvals a staff bell already lists live, above its updates (§3.7): a
 * request's announcement would count it twice, and stay behind once decided.
 */
const queueEvents: readonly InboxEvent[] = ['swap_requested', 'swap_accepted', 'leave_requested'];

/** A payload field as a uuid, null when it is not one, so a malformed row cannot fail the cast. */
const payloadId = (key: string) =>
  sql`(case when notification_log.payload->>(${key}::text) ~* ${uuidPattern.source} then (notification_log.payload->>(${key}::text))::uuid end)`;

/**
 * For a location manager, only rows about a location they hold now: the row's
 * own location (an attendance alert), its shift's or its period's. One whose
 * shift or period is gone is left out; one that names none (a leave decision,
 * a message) stays. In the statement, so rows from a location they left never
 * fill the page.
 */
function heldLocation(staff: Pick<TenantStaffAccess, 'locationIds'>): SQL {
  return sql`(case
    when jsonb_typeof(notification_log.payload->'locationId') = 'string' then ${locationScopeSql(staff, payloadId('locationId'))}
    when jsonb_typeof(notification_log.payload->'shiftId') = 'string' then exists (select 1 from scheduling.shift s
      where s.business_id = notification_log.business_id and s.id = ${payloadId('shiftId')} and ${locationScopeSql(staff, sql`s.location_id`)})
    when jsonb_typeof(notification_log.payload->'periodId') = 'string' then exists (select 1 from scheduling.schedule_period p
      where p.business_id = notification_log.business_id and p.id = ${payloadId('periodId')} and ${locationScopeSql(staff, sql`p.location_id`)})
    else true
  end)`;
}

/** One string field of a payload, or null. */
function field(payload: unknown, key: string): string | null {
  const value = ((payload ?? {}) as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

/** The distinct well-formed ids a payload field holds across rows. */
function idsOf(rows: { payload: unknown }[], key: string): string[] {
  return [...new Set(rows.flatMap((row) => {
    const id = field(row.payload, key);
    return id !== null && uuidPattern.test(id) ? [id] : [];
  }))];
}

const ruleIds: readonly unknown[] = [...brokenRuleIds, 'overlap'];

/** The rules an automatic claim broke, as its managers' copy logged them; a code no sentence exists for is dropped. */
function readWarnings(payload: unknown): PrecheckResult[] {
  const value = ((payload ?? {}) as Record<string, unknown>).warnings;
  return Array.isArray(value) ? value.filter((rule): rule is PrecheckResult => ruleIds.includes(rule)) : [];
}

/** An attendance alert's day, when its payload carries one whole. */
function readDay(payload: unknown): { employeeId: string; locationId: string; date: string } | null {
  const fields = (payload ?? {}) as Record<string, unknown>;
  const { employeeId, locationId, date } = fields;
  return typeof employeeId === 'string' && uuidPattern.test(employeeId) && typeof locationId === 'string' && typeof date === 'string'
    ? { employeeId, locationId, date }
    : null;
}

/**
 * Who reads: the login, and for the staff bell the locations a manager holds
 * now (`'all'` for an owner). The employee bell passes no `staff`.
 */
type Reader = { businessId: string; userId: string; staff?: Pick<TenantStaffAccess, 'locationIds'> };

async function readInbox(tx: Tx, { businessId, userId, staff }: Reader): Promise<Inbox> {
  const shown = await tx
    .select({
      id: notificationLog.id,
      eventType: notificationLog.eventType,
      payload: notificationLog.payload,
      status: notificationLog.status,
      otherFailed: sql<boolean>`exists(select 1 from scheduling.notification_log delivery where delivery.business_id=notification_log.business_id and delivery.recipient_user_id=notification_log.recipient_user_id and delivery.payload->>'deliveryOf'=notification_log.id::text and delivery.status='failed')`,
      otherPending: sql<boolean>`exists(select 1 from scheduling.notification_log delivery where delivery.business_id=notification_log.business_id and delivery.recipient_user_id=notification_log.recipient_user_id and delivery.payload->>'deliveryOf'=notification_log.id::text and delivery.status='pending_link')`,
      readAt: notificationLog.readAt,
      createdAt: notificationLog.createdAt,
    })
    .from(notificationLog)
    .where(and(
      eq(notificationLog.businessId, businessId),
      eq(notificationLog.recipientUserId, userId),
      sql`not (${notificationLog.payload} ? 'deliveryOf')`,
      inArray(notificationLog.eventType, staff ? inboxEvents.filter((event) => !queueEvents.includes(event)) : [...inboxEvents]),
      staff && staff.locationIds !== 'all' ? heldLocation(staff) : undefined,
    ))
    .orderBy(desc(notificationLog.createdAt), desc(notificationLog.id))
    .limit(PAGE_SIZE);

  // The staff bell links a swap update to its shift on the schedule.
  const shiftIds = staff ? idsOf(shown, 'shiftId') : [];
  const shifts = new Map(shiftIds.length === 0 ? [] : (await tx
    .select({ id: shift.id, periodId: shift.periodId })
    .from(shift)
    .where(and(eq(shift.businessId, businessId), inArray(shift.id, shiftIds))))
    .map((found) => [found.id, found]));

  const days = new Map(shown.filter((row) => isAttendanceAlert(row.eventType)).map((row) => [row.id, readDay(row.payload)]));
  const subjects = [...new Set([...days.values()].flatMap((day) => (day ? [day.employeeId] : [])))];
  const names = new Map(subjects.length === 0 ? [] : (await tx
    .select({ id: employee.id, firstName: employee.firstName, lastName: employee.lastName })
    .from(employee)
    .where(and(eq(employee.businessId, businessId), inArray(employee.id, subjects))))
    .map((person) => [person.id, personName(person)]));
  // The taker of an automatic approval, named now rather than when it was
  // written, as an attendance alert's person is (§2.5).
  const automatic = staff ? shown.filter((row) => row.eventType === 'swap_approved'
    && ((row.payload ?? {}) as Record<string, unknown>).automatic === true) : [];
  const swapIds = idsOf(automatic, 'swapId');
  const takers = new Map(swapIds.length === 0 ? [] : (await tx
    .select({
      id: shiftSwapRequest.id, requestedBy: shiftSwapRequest.requestedByEmployeeId, takenBy: shiftSwapRequest.targetEmployeeId,
      firstName: employee.firstName, lastName: employee.lastName,
    })
    .from(shiftSwapRequest)
    .innerJoin(employee, and(eq(employee.id, shiftSwapRequest.targetEmployeeId), eq(employee.businessId, shiftSwapRequest.businessId)))
    .where(and(eq(shiftSwapRequest.businessId, businessId), inArray(shiftSwapRequest.id, swapIds))))
    .map((request) => [request.id, { name: personName(request), offer: request.takenBy !== request.requestedBy }]));
  // Who answered an ask to cover, named now (§2.5), on the managers' copy.
  const answers = staff ? shown.filter((row) => row.eventType === 'cover_accepted' || row.eventType === 'cover_declined') : [];
  const coverIds = idsOf(answers, 'coverRequestId');
  const answerers = new Map(coverIds.length === 0 ? [] : (await tx
    .select({ id: coverRequest.id, firstName: employee.firstName, lastName: employee.lastName })
    .from(coverRequest)
    .innerJoin(employee, and(eq(employee.id, coverRequest.employeeId), eq(employee.businessId, coverRequest.businessId)))
    .where(and(eq(coverRequest.businessId, businessId), inArray(coverRequest.id, coverIds))))
    .map((request) => [request.id, personName(request)]));
  const items = shown
    .map((row): InboxItem => {
      const day = days.get(row.id);
      const swapId = field(row.payload, 'swapId');
      const shiftId = field(row.payload, 'shiftId');
      const taker = swapId !== null && automatic.includes(row) ? takers.get(swapId) : undefined;
      return {
        id: row.id,
        event: row.eventType as InboxEvent,
        ...readPayload(row.payload),
        createdAt: row.createdAt.toISOString(),
        read: row.readAt !== null,
        readAt: row.readAt?.toISOString() ?? null,
        pendingLink: row.status === 'pending_link' || row.otherPending,
        failed: row.status === 'failed' || row.otherFailed,
        attendance: day ? { ...day, name: names.get(day.employeeId) ?? '' } : null,
        taken: taker ? { ...taker, warnings: readWarnings(row.payload) } : null,
        shiftPeriodId: shiftId !== null ? shifts.get(shiftId)?.periodId ?? null : null,
        person: answers.includes(row) ? answerers.get(field(row.payload, 'coverRequestId') ?? '') ?? null : null,
      };
    });

  return {
    items,
    unread: items.filter((item) => !item.read).length,
    timeZone: await tenantTimeZone(tx, businessId),
  };
}

export async function listMyNotifications(
  request: OwnerRequest,
): Promise<Inbox | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, (tx) => readInbox(tx, access));
}

/**
 * The owner's or manager's own updates for the header bell: their
 * history rows less the approvals the bell lists live, within the locations a
 * manager holds now.
 */
export async function listStaffNotifications(
  request: OwnerRequest,
): Promise<Inbox | { error: EmployeeAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, (tx) => readInbox(tx, { ...access, staff: access }));
}

/** Stamps the reader's own unread rows, all of them or the ones named; already read rows keep their first timestamp. */
async function markRead(tx: Tx, businessId: string, userId: string, ids?: string[]): Promise<{ read: number }> {
  const marked = await tx
    .update(notificationLog)
    .set({ readAt: sql`now()` })
    .where(and(
      eq(notificationLog.businessId, businessId),
      eq(notificationLog.recipientUserId, userId),
      isNull(notificationLog.readAt),
      ids ? inArray(notificationLog.id, ids) : undefined,
    ))
    .returning({ id: notificationLog.id });
  return { read: marked.length };
}

/**
 * Marks everything this person can see as read — §3.7 says log entries are
 * marked `read_at` on view, and the page shows the whole list at once. Already
 * read rows keep their first timestamp.
 */
export async function markNotificationsRead(
  request: OwnerRequest,
): Promise<{ read: number } | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, (tx) => markRead(tx, access.businessId, access.userId));
}

const shownIds = z.object({ ids: z.array(z.string().regex(uuidPattern)).min(1).max(PAGE_SIZE) }).strict();

/**
 * Marks read the updates the staff bell showed when it was opened:
 * the ids it rendered, so a row that arrived since stays unread. An id that is
 * not the caller's own row in this tenant marks nothing.
 */
export async function markStaffNotificationsRead(
  request: OwnerRequest,
  input: unknown,
): Promise<{ read: number } | { error: EmployeeAccessError | 'invalid_request' }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = shownIds.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, (tx) => markRead(tx, access.businessId, access.userId, parsed.data.ids));
}
