import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import {
  availabilityException,
  availabilityTemplate,
  weekdayPreference,
  certification,
  employee,
  employeePhoto,
  employeeCertification,
  employeePairRule,
  employeeLocation,
  employeeRole,
  leaveRequest,
  location,
  notificationLog,
  pushSubscription,
  agentGrant,
  calendarFeed,
  employeeTaxProfile,
  employeeHoursAllowance,
  joinRequest,
  role,
  shiftSwapRequest,
  coverRequest,
} from '../../db/schema/index';
import { exportMyAttendance, type AttendanceExport } from '../../modules/attendance/server/portability';
import { exportMyTasks, type TasksExport } from '../../modules/tasks/server/portability';
import { moduleAvailable } from '../modules/availability';
import { pairEntries } from '../../modules/attendance/server/variance';
import { breakOf } from '../../modules/scheduling/rules/interval';
import { tenantTimeZone } from '../../modules/scheduling/server/attendance-read';
import { effectiveRate, loadRates, rateInForce, salaryInForce, tenantToday } from '../../modules/scheduling/server/payroll/rates';
import { exportablePayload } from './payload';
import { employeeAccess } from '@/lib/auth/employee-access';
import { uuidPattern } from '../people/input';
import { employeeScope, tenantStaffAccess, type OwnerAccessError, type OwnerRequest, type TenantStaffAccess } from '../auth/tenant-access';
import { managerMayAct } from './requests';

/**
 * Article 20 portability (the project documentation §2.5): everything
 * Staatus holds about one employee, as one document. The shape is the same
 * whoever downloads it — the employee or the owner — because it is the
 * subject's data either way.
 *
 * It is a personal export, not a schedule: a shift carries only the requester's
 * own assignment, and no other employee's identifiers appear anywhere. That is
 * why `leave_request.decided_by_user_id` is left out — it names the manager,
 * not the subject.
 */
export type EmployeeDataExport = {
  exportedAt: string;
  /** Normalized portrait supplied by the subject; no original metadata is stored. */
  photo?: { contentType: string; encoding: 'base64'; data: string } | null;
  employee: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    dateOfBirth: string | null;
    isMinor: boolean;
    compulsoryEducation: boolean;
    gcalEmail: string | null;
    /** Chosen by the subject in the portal (§3.5). */
    calendarMode: 'off' | 'own' | 'team';
    minWeeklyHours: number | null;
    maxWeeklyHours: number | null;
    /** Provided by the subject in the portal, so Article 20 carries it (ADR 0019). */
    desiredWeeklyHours: number | null;
    /** A term of their own employment contract (§3.3 "Weekly rest"). */
    summedWorkingTime: boolean;
    /** The owner's judgement that their open-shift claims need no approval (ADR 0048): data held about them. */
    /** Owner-set payroll terms (payroll.md §2): the subject's own hourly rate in force today and agreed weekly hours. */
    payRate: string | null;
    /** Their monthly salary in force today (ADR 0046); `payRate` is then null. */
    monthlySalary: string | null;
    contractWeeklyHours: string | null;
    createdAt: string;
  };
  hoursAllowances: { month: string; maxHours: string; reason: string; approvedAt: string; revokedAt: string | null }[];
  locations: { id: string; name: string }[];
  /**
   * The roles the subject holds, each with the owner-set rate of the role and
   * the rate their work in it is paid at: `employee.payRate` when set, else the
   * role's (ADR 0038). A list, because one person can hold roles with
   * different rates. Right of access: a rate the business pays the subject is
   * data held about them. Null while a monthly salary covers every role.
   */
  roles: { id: string; name: string; roleRate: string | null; effectiveRate: string | null }[];
  /**
   * Every dated rate set for the subject (ADR 0044), past and future: for
   * every role (`roleId` null) or for one role; a null `rate` ends it from
   * that day; `per` says whether it is an hourly rate or a monthly salary
   * (ADR 0046). Their pay terms over time, so the right of access covers it.
   */
  payRates: { roleId: string | null; rate: string | null; per: 'hour' | 'month'; from: string }[];
  certifications: { id: string; name: string; issuedDate: string }[];
  availability: { id: string; weekday: number; startTime: string; endTime: string; kind: string }[];
  weekdayPreferences: { weekday: number; choice: string }[];
  calendarEditHistory: unknown[];
  calendarEditActions: { createdAt: string; applied: boolean }[];
  /**
   * The shift change record rows that name them: as holder after
   * the change, holder before it, or author. Nobody else is named.
   */
  shiftChanges: {
    kind: string; shiftId: string; changedAt: string; startsAt: string; endsAt: string;
    previousStartsAt: string | null; previousEndsAt: string | null;
    holder: boolean; previousHolder: boolean; changedBy: boolean;
  }[];
  availabilityExceptions: {
    id: string;
    exceptionDate: string;
    isAvailable: boolean;
    startTime: string | null;
    endTime: string | null;
    kind: string;
    leaveRequestId: string | null;
  }[];
  leaveRequests: {
    id: string;
    type: string;
    status: string;
    startDate: string;
    endDate: string;
    startTime: string | null;
    endTime: string | null;
    note: string | null;
    decidedAt: string | null;
    createdAt: string;
  }[];
  shifts: {
    id: string;
    startsAt: string;
    endsAt: string;
    locationName: string;
    roleName: string;
    assignedAt: string;
    /** The planned unpaid break (ADR 0059). */
    breakMinutes: number;
    /** The manager's note for them on that shift, shown to them alone. */
    note: string | null;
  }[];
  notifications: {
    id: string;
    eventType: string;
    channel: string;
    status: string;
    payload: unknown;
    sentAt: string | null;
    readAt: string | null;
    createdAt: string;
  }[];
  /**
   * Swaps and open-shift claims the subject is a party to. `direction` says
   * which: `requested` is one they offered or claimed, `received` is one
   * offered to them. Appended after `notifications` so the sections
   * exported before it keep their order.
   *
   * `note` and `shiftId` are only carried on a `requested` row. That is the
   * shift the subject was giving away or claiming, and the note is the one they
   * wrote. On a `received` row both belong to the colleague who offered it, and
   * this document must carry no other employee's data — a note is their free
   * text and could name a third party, and the shift id is their assignment.
   */
  shiftSwaps: {
    id: string;
    shiftId: string | null;
    direction: 'requested' | 'received';
    status: string;
    note: string | null;
    decidedAt: string | null;
    createdAt: string;
  }[];
  /**
   * Each time a manager asked the subject to cover an open shift (ADR 0068),
   * with how it ended. No manager is named: the asking login is not the
   * subject's data.
   */
  coverRequests: {
    id: string;
    shiftId: string;
    status: string;
    expiresAt: string;
    respondedAt: string | null;
    decidedAt: string | null;
    createdAt: string;
  }[];
  /**
   * Hours the subject clocked, from the time-and-attendance module. The
   * document belongs to the platform and each module contributes its own
   * section through its own read, while no module reads another's tables (T&A
   * design §2 "GDPR").
   */
  attendance?: AttendanceExport;
  /** Owner-set preferences about the subject, without colleagues' identities. */
  workingRelationships?: { avoidedPairCount: number; experiencedSupportCount: number; supportsEmployeeCount: number };
  /**
   * Browsers the subject enabled Web Push on in this tenant. The
   * encryption keys are left out: they are the browser's secret, not a fact
   * about the person, and the endpoint already identifies the device.
   */
  pushSubscriptions?: { endpoint: string; createdAt: string; lastSuccessAt: string | null }[];
  /** Private calendar links the subject minted (ADR 0031); only a hash is stored, so no link is exported. */
  calendarFeeds?: { createdAt: string; lastFetchedAt: string | null }[];
  /** AI apps the subject connected to act as them (ADR 0069); only token digests are stored, so no token is exported. */
  aiApps?: { clientName: string; scopes: string[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }[];
  /** A request to join through the business's join link from their address, still waiting (ADR 0060). */
  joinRequests?: { firstName: string; lastName: string; email: string; createdAt: string }[];
  /** Owner-set tax settings for the net pay estimate (ADR 0034), like the pay rate: their contract's terms. */
  taxProfile?: { jurisdiction: string; settings: unknown; updatedAt: string } | null;
  /**
   * Planned against actual minutes per calendar month in the business's time
   * zone, totals of the `shifts` and `attendance.timeEntries` above, by the
   * attendance report's arithmetic (`pairEntries`). Months rather than
   * accounting periods: a period is per location and the subject may work at
   * several. `actualMinutes` is null when no time entry is recorded for them.
   */
  hours?: { timeZone: string; months: { month: string; plannedMinutes: number; actualMinutes: number | null }[] };
  /**
   * Tasks assigned to the subject or completed by them, the recurrences
   * assigned to them, the checklist items they ticked, the comments they
   * wrote and the files they uploaded, from the Tasks module's own read
   * (tasks.md §3d.6, §3d.8). The same in a
   * manager's copy: no pay is involved. Read
   * whether or not the module is on, since the data outlives the toggle; where
   * the deployment does not offer Tasks (§3d.1) an empty section is left out.
   */
  tasks?: TasksExport;
  /**
   * Set when a location manager downloaded the document (owner decision
   * 2026-10-26): pay is the owner's (ADR 0049), so the subject's pay
   * rate, monthly salary, agreed hours, role and effective rates, dated rates
   * and tax settings were left out, and their nulls and empty lists here mean
   * withheld, not absent. Tips stay, as managers see tip pools.
   */
  payWithheld?: true;
};

export type PortabilityError = OwnerAccessError | 'invalid_id' | 'unknown_employee';

const iso = (value: Date | null) => value?.toISOString() ?? null;

/**
 * Pure. Month totals of the exported shifts and time entries, through the
 * attendance report's own pairing, so a month reads what the owner's period
 * report reads for it: a shift on the date it starts, an entry on its shift's
 * date or else its clock-in date, voided entries left out, an open one counted
 * up to `now`. Location names stand in for the ids pairing groups by.
 * Planned minutes leave each shift's planned unpaid break out, as My reports
 * counts them (ADR 0059); the attendance report compares full length.
 */
export function hoursByMonth(
  shifts: EmployeeDataExport['shifts'],
  entries: AttendanceExport['timeEntries'],
  timeZone: string,
  now: Date,
): NonNullable<EmployeeDataExport['hours']> {
  const days = pairEntries(
    shifts.map((s) => ({
      shiftId: s.id, employeeId: '', employeeName: '', locationId: s.locationName, locationName: s.locationName,
      start: new Date(s.startsAt), end: new Date(s.endsAt),
    })),
    entries.map((e) => ({
      id: e.id, employeeId: '', employeeName: '', locationId: e.locationName, locationName: e.locationName,
      shiftId: e.shiftId, status: e.status, corrected: false,
      clockedInAt: new Date(e.clockedInAt), clockedOutAt: e.clockedOutAt === null ? null : new Date(e.clockedOutAt),
    })),
    timeZone,
    now,
  );
  const breaks = new Map(shifts.map((s) => [s.id, s.breakMinutes]));
  const pauseMinutes = (s: { shiftId: string; start: Date; end: Date }) => {
    const pause = breakOf({ start: s.start, end: s.end, breakMinutes: breaks.get(s.shiftId) });
    return pause ? (pause.end.getTime() - pause.start.getTime()) / 60_000 : 0;
  };
  const months = new Map<string, { month: string; plannedMinutes: number; actualMinutes: number | null }>();
  for (const day of days) {
    const month = day.date.slice(0, 7);
    const total = months.get(month) ?? { month, plannedMinutes: 0, actualMinutes: entries.length === 0 ? null : 0 };
    total.plannedMinutes += day.scheduledMinutes - day.shifts.reduce((sum, s) => sum + pauseMinutes(s), 0);
    if (total.actualMinutes !== null) total.actualMinutes += day.actualMinutes;
    months.set(month, total);
  }
  return { timeZone, months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)) };
}

/**
 * One tenant transaction for every section, so no read can escape the RLS
 * predicate. Returns null when the employee is not this tenant's; the caller
 * decides which error that is.
 *
 * For a location manager (`manager`), `managerMayAct` runs first in the same
 * transaction and keeps the person's row locked through every read, so what
 * it checked is what is exported. No pay is read at all (`payWithheld`), and
 * the pairing counts leave out rules with colleagues the manager does not see.
 */
async function collect(businessId: string, employeeId: string, manager?: TenantStaffAccess): Promise<EmployeeDataExport | null | 'not_found' | 'forbidden'> {
  const withPay = !manager;
  return withTenantContext(businessId, async (tx) => {
    if (manager) {
      const allowed = await managerMayAct(tx, manager, employeeId);
      if (allowed !== 'ok') return allowed;
    }
    const [person] = await tx
      .select({
        id: employee.id,
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
        phone: employee.phone,
        dateOfBirth: employee.dateOfBirth,
        isMinor: employee.isMinor,
        compulsoryEducation: employee.compulsoryEducation,
        gcalEmail: employee.gcalEmail,
        calendarMode: employee.calendarMode,
        minWeeklyHours: employee.minWeeklyHours,
        maxWeeklyHours: employee.maxWeeklyHours,
        desiredWeeklyHours: employee.desiredWeeklyHours,
        summedWorkingTime: employee.summedWorkingTime,
        contractWeeklyHours: employee.contractWeeklyHours,
        createdAt: employee.createdAt,
        userId: employee.userId,
        erasedAt: employee.erasedAt,
      })
      .from(employee)
      .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));
    if (!person) return null;
    // The login link is how the notification log is addressed, not something
    // the subject's own export should carry back out.
    const { userId, createdAt, erasedAt, contractWeeklyHours, ...personal } = person;

    const locations = await tx
      .select({ id: location.id, name: location.name })
      .from(employeeLocation)
      .innerJoin(location, and(
        eq(location.id, employeeLocation.locationId),
        eq(location.businessId, employeeLocation.businessId),
      ))
      .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, businessId)))
      .orderBy(asc(location.name));

    const rates = withPay ? await loadRates(tx, businessId) : [];
    const today = await tenantToday(tx, businessId);
    const roles = await tx
      .select({ id: role.id, name: role.name })
      .from(employeeRole)
      .innerJoin(role, and(
        eq(role.id, employeeRole.roleId),
        eq(role.businessId, employeeRole.businessId),
      ))
      .where(and(eq(employeeRole.employeeId, employeeId), eq(employeeRole.businessId, businessId)))
      .orderBy(asc(role.name));

    const certifications = await tx
      .select({
        id: certification.id,
        name: certification.name,
        issuedDate: employeeCertification.issuedDate,
      })
      .from(employeeCertification)
      .innerJoin(certification, and(
        eq(certification.id, employeeCertification.certificationId),
        eq(certification.businessId, employeeCertification.businessId),
      ))
      .where(and(
        eq(employeeCertification.employeeId, employeeId),
        eq(employeeCertification.businessId, businessId),
      ))
      .orderBy(asc(certification.name));

    const availability = await tx
      .select({
        id: availabilityTemplate.id,
        weekday: availabilityTemplate.weekday,
        startTime: availabilityTemplate.startTime,
        endTime: availabilityTemplate.endTime,
        kind: availabilityTemplate.kind,
      })
      .from(availabilityTemplate)
      .where(and(
        eq(availabilityTemplate.employeeId, employeeId),
        eq(availabilityTemplate.businessId, businessId),
      ))
      .orderBy(asc(availabilityTemplate.weekday), asc(availabilityTemplate.startTime));

    const weekdayPreferences = await tx.select({ weekday: weekdayPreference.weekday, choice: weekdayPreference.choice })
      .from(weekdayPreference).where(and(eq(weekdayPreference.employeeId, employeeId), eq(weekdayPreference.businessId, businessId)))
      .orderBy(asc(weekdayPreference.weekday));

    const availabilityExceptions = await tx
      .select({
        id: availabilityException.id,
        exceptionDate: availabilityException.exceptionDate,
        isAvailable: availabilityException.isAvailable,
        startTime: availabilityException.startTime,
        endTime: availabilityException.endTime,
        kind: availabilityException.kind,
        leaveRequestId: availabilityException.leaveRequestId,
      })
      .from(availabilityException)
      .where(and(
        eq(availabilityException.employeeId, employeeId),
        eq(availabilityException.businessId, businessId),
      ))
      .orderBy(asc(availabilityException.exceptionDate), asc(availabilityException.id));

    const leaveRequests = await tx
      .select({
        id: leaveRequest.id,
        type: leaveRequest.type,
        status: leaveRequest.status,
        startDate: leaveRequest.startDate,
        endDate: leaveRequest.endDate,
        startTime: leaveRequest.startTime,
        endTime: leaveRequest.endTime,
        note: leaveRequest.note,
        decidedAt: leaveRequest.decidedAt,
        createdAt: leaveRequest.createdAt,
      })
      .from(leaveRequest)
      .where(and(eq(leaveRequest.employeeId, employeeId), eq(leaveRequest.businessId, businessId)))
      .orderBy(asc(leaveRequest.startDate), asc(leaveRequest.id));

    // Published periods only and the full history, unlike the portal's upcoming
    // list: a past shift is still data held about the person. Instants are
    // selected as epochs for the same reason as `listMyShifts` — Drizzle hands
    // back Postgres' text form, which `new Date` does not parse portably.
    const { rows } = await tx.execute(sql`
      select
        s.id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        extract(epoch from a.assigned_at) as assigned_at,
        s.break_minutes,
        l.name as location_name,
        r.name as role_name,
        s.note
      from scheduling.shift_assignment a
      join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      where a.business_id = ${businessId}
        and a.employee_id = ${employeeId}
        and p.status = 'published'
      order by lower(s.time_range), s.id
    `);

    // The log is addressed to the login identity, so an erased employee — whose
    // `user_id` is nulled (§2.5) — has none left to export.
    const notifications = userId === null ? [] : await tx
      .select({
        id: notificationLog.id,
        eventType: notificationLog.eventType,
        channel: notificationLog.channel,
        status: notificationLog.status,
        payload: notificationLog.payload,
        sentAt: notificationLog.sentAt,
        readAt: notificationLog.readAt,
        createdAt: notificationLog.createdAt,
      })
      .from(notificationLog)
      .where(and(
        eq(notificationLog.recipientUserId, userId),
        eq(notificationLog.businessId, businessId),
      ))
      .orderBy(asc(notificationLog.createdAt), asc(notificationLog.id));

    // Both directions: a swap offered to the subject is data held about them
    // too. No counterparty identifier appears either way, so the row says who
    // the subject was to it and nothing about the other person.
    const swaps = await tx
      .select({
        id: shiftSwapRequest.id,
        shiftId: shiftSwapRequest.shiftId,
        requestedByEmployeeId: shiftSwapRequest.requestedByEmployeeId,
        status: shiftSwapRequest.status,
        note: shiftSwapRequest.note,
        decidedAt: shiftSwapRequest.decidedAt,
        createdAt: shiftSwapRequest.createdAt,
      })
      .from(shiftSwapRequest)
      .where(and(
        eq(shiftSwapRequest.businessId, businessId),
        or(
          eq(shiftSwapRequest.requestedByEmployeeId, employeeId),
          eq(shiftSwapRequest.targetEmployeeId, employeeId),
        ),
      ))
      .orderBy(asc(shiftSwapRequest.createdAt), asc(shiftSwapRequest.id));

    const covers = await tx
      .select({
        id: coverRequest.id,
        shiftId: coverRequest.shiftId,
        status: coverRequest.status,
        expiresAt: coverRequest.expiresAt,
        respondedAt: coverRequest.respondedAt,
        decidedAt: coverRequest.decidedAt,
        createdAt: coverRequest.createdAt,
      })
      .from(coverRequest)
      .where(and(eq(coverRequest.businessId, businessId), eq(coverRequest.employeeId, employeeId)))
      .orderBy(asc(coverRequest.createdAt), asc(coverRequest.id));

    const pushDevices = userId === null ? [] : await tx
      .select({ endpoint: pushSubscription.endpoint, createdAt: pushSubscription.createdAt, lastSuccessAt: pushSubscription.lastSuccessAt })
      .from(pushSubscription)
      .where(and(eq(pushSubscription.userId, userId), eq(pushSubscription.businessId, businessId)))
      .orderBy(asc(pushSubscription.createdAt), asc(pushSubscription.id));

    const feeds = await tx.select({ createdAt: calendarFeed.createdAt, lastFetchedAt: calendarFeed.lastFetchedAt })
      .from(calendarFeed)
      .where(and(eq(calendarFeed.employeeId, employeeId), eq(calendarFeed.businessId, businessId)))
      .orderBy(asc(calendarFeed.createdAt), asc(calendarFeed.id));

    const apps = userId === null ? [] : await tx
      .select({ clientName: agentGrant.clientName, scopes: agentGrant.scopes, createdAt: agentGrant.createdAt, lastUsedAt: agentGrant.lastUsedAt, revokedAt: agentGrant.revokedAt })
      .from(agentGrant)
      .where(and(eq(agentGrant.userId, userId), eq(agentGrant.businessId, businessId)))
      .orderBy(asc(agentGrant.createdAt), asc(agentGrant.id));

    const asked = personal.email === null ? [] : await tx.select({
      firstName: joinRequest.firstName, lastName: joinRequest.lastName, email: joinRequest.email, createdAt: joinRequest.createdAt,
    }).from(joinRequest)
      .where(and(eq(joinRequest.businessId, businessId), eq(joinRequest.email, personal.email.trim().toLowerCase())));

    const [taxProfile] = !withPay ? [] : await tx.select({
      jurisdiction: employeeTaxProfile.jurisdiction, settings: employeeTaxProfile.settings, updatedAt: employeeTaxProfile.updatedAt,
    }).from(employeeTaxProfile)
      .where(and(eq(employeeTaxProfile.employeeId, employeeId), eq(employeeTaxProfile.businessId, businessId)));

    const allowanceRows = await tx.select({ month: employeeHoursAllowance.month, maxHours: employeeHoursAllowance.maxHours,
      reason: employeeHoursAllowance.reason, approvedAt: employeeHoursAllowance.approvedAt, revokedAt: employeeHoursAllowance.revokedAt,
    }).from(employeeHoursAllowance).where(and(eq(employeeHoursAllowance.businessId, businessId), eq(employeeHoursAllowance.employeeId, employeeId)))
      .orderBy(asc(employeeHoursAllowance.month), asc(employeeHoursAllowance.approvedAt));

    let pairRules = await tx.select().from(employeePairRule).where(and(eq(employeePairRule.businessId, businessId),
      or(eq(employeePairRule.employeeId, employeeId), eq(employeePairRule.otherEmployeeId, employeeId))));
    if (manager) {
      const colleague = (rule: typeof pairRules[number]) => (rule.employeeId === employeeId ? rule.otherEmployeeId : rule.employeeId);
      const others = [...new Set(pairRules.map(colleague))];
      const seen = new Set(others.length === 0 ? [] : (await tx.select({ id: employee.id }).from(employee)
        .where(and(eq(employee.businessId, businessId), inArray(employee.id, others), employeeScope(manager, employee.id)))).map((row) => row.id));
      pairRules = pairRules.filter((rule) => seen.has(colleague(rule)));
    }

    const [photo] = await tx.select({ contentType: employeePhoto.contentType, bytes: employeePhoto.bytes })
      .from(employeePhoto)
      .where(and(eq(employeePhoto.businessId, businessId), eq(employeePhoto.employeeId, employeeId)));

    const attendance = await exportMyAttendance(tx, businessId, employeeId);
    const exportedAt = new Date();
    const shifts = rows.map((row) => ({
      id: String(row.id),
      startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
      endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
      locationName: String(row.location_name),
      roleName: String(row.role_name),
      assignedAt: new Date(Number(row.assigned_at) * 1000).toISOString(),
      breakMinutes: Number(row.break_minutes),
      note: row.note == null ? null : String(row.note),
    }));
    // An erased person's shift that has not started will not be worked by
    // them (ADR 0027: it reads as open), so it is not planned hours; the
    // shift itself stays in the list, as the published row does.
    const planned = erasedAt === null ? shifts : shifts.filter((s) => new Date(s.startsAt) <= exportedAt);

    // Return only this subject's side of a temporary history step, never a colleague's.
    const historyRows = await tx.execute(sql`select case when step->'before'->>'employeeId'=${employeeId} then step->'before' else null end as before,
      case when step->'after'->>'employeeId'=${employeeId} then step->'after' else null end as after
      from scheduling.calendar_history h cross join lateral jsonb_array_elements(h.steps) step
      where h.business_id=${businessId} and (step->'before'->>'employeeId'=${employeeId} or step->'after'->>'employeeId'=${employeeId})`);

    const actionRows = userId ? await tx.execute(sql`select created_at, applied from scheduling.calendar_history where business_id=${businessId} and user_id=${userId}`) : { rows: [] };
    const changeRows = await tx.execute(sql`
      select kind, shift_id, extract(epoch from changed_at) as changed_at,
        extract(epoch from lower(time_range)) as starts_at, extract(epoch from upper(time_range)) as ends_at,
        extract(epoch from lower(previous_time_range)) as previous_starts_at, extract(epoch from upper(previous_time_range)) as previous_ends_at,
        break_minutes, previous_break_minutes,
        employee_id is not distinct from ${employeeId}::uuid as holder,
        previous_employee_id is not distinct from ${employeeId}::uuid as previous_holder,
        actor_employee_id is not distinct from ${employeeId}::uuid as changed_by
      from scheduling.shift_change
      where business_id = ${businessId}
        and ${employeeId}::uuid in (employee_id, previous_employee_id, actor_employee_id)
      order by changed_at, id`);
    const epochIso = (value: unknown) => (value == null ? null : new Date(Number(value) * 1000).toISOString());

    return {
      exportedAt: exportedAt.toISOString(),
      calendarEditHistory: historyRows.rows,
      calendarEditActions: actionRows.rows.map(row => ({ createdAt: new Date(String(row.created_at)).toISOString(), applied: Boolean(row.applied) })),
      shiftChanges: changeRows.rows.map((row) => ({
        kind: String(row.kind), shiftId: String(row.shift_id), changedAt: epochIso(row.changed_at)!,
        startsAt: epochIso(row.starts_at)!, endsAt: epochIso(row.ends_at)!,
        previousStartsAt: epochIso(row.previous_starts_at), previousEndsAt: epochIso(row.previous_ends_at),
        breakMinutes: row.break_minutes == null ? null : Number(row.break_minutes),
        previousBreakMinutes: row.previous_break_minutes == null ? null : Number(row.previous_break_minutes),
        holder: row.holder === true, previousHolder: row.previous_holder === true, changedBy: row.changed_by === true,
      })),
      employee: {
        ...personal, payRate: rateInForce(rates, { employeeId, roleId: null }, today), monthlySalary: salaryInForce(rates, employeeId, today),
        contractWeeklyHours: withPay ? contractWeeklyHours : null,
        createdAt: createdAt.toISOString(),
      },
      hoursAllowances: allowanceRows.map((row) => ({ ...row, approvedAt: row.approvedAt.toISOString(), revokedAt: iso(row.revokedAt) })),
      locations,
      roles: roles.map((row) => ({
        ...row,
        roleRate: rateInForce(rates, { employeeId: null, roleId: row.id }, today),
        effectiveRate: salaryInForce(rates, employeeId, today) === null ? effectiveRate(rates, { employeeId, roleId: row.id, date: today }) : null,
      })),
      payRates: rates.filter((entry) => entry.employeeId === employeeId)
        .sort((a, b) => a.from.localeCompare(b.from) || (a.roleId ?? '').localeCompare(b.roleId ?? ''))
        .map(({ roleId, rate, per = 'hour', from }) => ({ roleId, rate, per, from })),
      certifications,
      availability,
      weekdayPreferences,
      availabilityExceptions,
      leaveRequests: leaveRequests.map((row) => ({
        ...row,
        decidedAt: iso(row.decidedAt),
        createdAt: row.createdAt.toISOString(),
      })),
      shifts,
      notifications: notifications.map((row) => ({
        ...row,
        payload: exportablePayload(row.eventType, row.payload),
        sentAt: iso(row.sentAt),
        readAt: iso(row.readAt),
        createdAt: row.createdAt.toISOString(),
      })),
      shiftSwaps: swaps.map(({ requestedByEmployeeId, ...row }) => {
        const mine = requestedByEmployeeId === employeeId;
        return {
          ...row,
          direction: mine ? ('requested' as const) : ('received' as const),
          shiftId: mine ? row.shiftId : null,
          note: mine ? row.note : null,
          decidedAt: iso(row.decidedAt),
          createdAt: row.createdAt.toISOString(),
        };
      }),
      coverRequests: covers.map((row) => ({
        ...row,
        expiresAt: row.expiresAt.toISOString(),
        respondedAt: iso(row.respondedAt),
        decidedAt: iso(row.decidedAt),
        createdAt: row.createdAt.toISOString(),
      })),
      workingRelationships: {
        avoidedPairCount: pairRules.filter((r) => r.kind === 'avoid').length,
        experiencedSupportCount: pairRules.filter((r) => r.kind === 'mentor' && r.employeeId === employeeId).length,
        supportsEmployeeCount: pairRules.filter((r) => r.kind === 'mentor' && r.otherEmployeeId === employeeId).length,
      },
      pushSubscriptions: pushDevices.map((row) => ({
        endpoint: row.endpoint,
        createdAt: row.createdAt.toISOString(),
        lastSuccessAt: iso(row.lastSuccessAt),
      })),
      calendarFeeds: feeds.map((row) => ({ createdAt: row.createdAt.toISOString(), lastFetchedAt: iso(row.lastFetchedAt) })),
      aiApps: apps.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), lastUsedAt: iso(row.lastUsedAt), revokedAt: iso(row.revokedAt) })),
      joinRequests: asked.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
      taxProfile: taxProfile ? { ...taxProfile, updatedAt: taxProfile.updatedAt.toISOString() } : null,
      attendance,
      hours: hoursByMonth(planned, attendance.timeEntries, await tenantTimeZone(tx, businessId), exportedAt),
      photo: photo ? { contentType: photo.contentType, encoding: 'base64', data: photo.bytes.toString('base64') } : null,
      ...withTasks(await exportMyTasks(tx, businessId, employeeId, userId)),
      ...(withPay ? {} : { payWithheld: true as const }),
    } satisfies EmployeeDataExport;
  });
}

function withTasks(tasks: TasksExport) {
  const held = tasks.tasks.length + tasks.recurrences.length + tasks.checklistTicks.length + tasks.comments.length
    + tasks.attachments.length > 0;
  return moduleAvailable('tasks') || held ? { tasks } : {};
}

/** The signed-in employee's own record. */
export async function exportMyData(
  request: OwnerRequest,
): Promise<{ export: EmployeeDataExport } | { error: PortabilityError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  const data = await collect(access.businessId, access.employeeId);
  return data && typeof data === 'object' ? { export: data } : { error: 'not_found' };
}

/**
 * The same record, fulfilled on the employee's behalf (§2.5) by the owner, or
 * by a location manager for someone `managerMayAct` leaves to them, without
 * pay.
 */
export async function exportEmployeeData(
  request: OwnerRequest,
  employeeId: string,
): Promise<{ export: EmployeeDataExport } | { error: PortabilityError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  const data = await collect(access.businessId, employeeId, access.locationIds === 'all' ? undefined : access);
  if (data === 'forbidden') return { error: 'forbidden' };
  return data && data !== 'not_found' ? { export: data } : { error: 'unknown_employee' };
}
