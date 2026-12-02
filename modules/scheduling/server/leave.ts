import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { availabilityException, employee, leaveRequest } from '../../../db/schema/index';
import { notifyLeaveDecision, notifyLeaveRequested } from './notifications/request-notify';
import { employeeScope, readableEmployee, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import { DAY_MS } from '../../../lib/dates';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import type { Tx } from '../../../db/tx';

export type LeaveType = 'holiday' | 'sick' | 'unpaid' | 'other';
export type LeaveStatus = 'pending' | 'approved' | 'declined';

export type LeaveRequestSummary = {
  id: string;
  employeeId: string;
  type: LeaveType;
  status: LeaveStatus;
  startDate: string;
  endDate: string;
  note: string | null;
  decidedAt: string | null;
  createdAt: string;
};

type LeaveError = EmployeeAccessError | 'invalid_request' | 'invalid_id';

const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Every calendar date the range covers, ends included. */
function datesBetween(startDate: string, endDate: string): string[] {
  const start = utc(startDate);
  const count = Math.round((utc(endDate) - start) / DAY_MS) + 1;
  return Array.from({ length: count }, (_, day) =>
    new Date(start + day * DAY_MS).toISOString().slice(0, 10));
}

/**
 * Leave days of one approved request inside the inclusive dates `[from, to]`
 * (owner decision 2026-10-27, the one count for My reports and payroll):
 * every calendar day it covers there, weekends included, except that a
 * public holiday inside holiday leave is not a leave day. A request with
 * times counts its dates whole, as approval blocks them whole.
 */
export function leaveDaysIn(
  leave: { type: LeaveType; startDate: string; endDate: string },
  window: { from: string; to: string },
  isPublicHoliday: (date: string) => boolean,
): number {
  const from = leave.startDate > window.from ? leave.startDate : window.from;
  const to = leave.endDate < window.to ? leave.endDate : window.to;
  if (to < from) return 0;
  return datesBetween(from, to).filter((date) => leave.type !== 'holiday' || !isPublicHoliday(date)).length;
}

// Approval writes one exception row per day, so the range is bounded here
// rather than letting a typo expand into a decade of blocking rows.
const maxDays = 366;

// Whole-day leave only (§3.8 asks for type, date range and a note); the
// partial-day columns on the table stay null until a package needs them.
const leaveInput = z.object({
  type: z.enum(['holiday', 'sick', 'unpaid', 'other']),
  startDate: isoDateValue,
  endDate: isoDateValue,
  note: z.union([z.string().max(1000), z.null()])
    .transform((value) => (typeof value === 'string' ? value.trim() : '') || null),
}).strict()
  .refine(({ startDate, endDate }) => endDate >= startDate)
  .refine(({ startDate, endDate }) => (utc(endDate) - utc(startDate)) / DAY_MS < maxDays)
  // "Other" has no fixed meaning like holiday/sick/unpaid, so it must say what it is.
  .refine(({ type, note }) => type !== 'other' || note !== null);

const decisionInput = z.object({ decision: z.enum(['approve', 'decline']) }).strict();

const columns = {
  id: leaveRequest.id,
  employeeId: leaveRequest.employeeId,
  type: leaveRequest.type,
  status: leaveRequest.status,
  startDate: leaveRequest.startDate,
  endDate: leaveRequest.endDate,
  note: leaveRequest.note,
  decidedAt: leaveRequest.decidedAt,
  createdAt: leaveRequest.createdAt,
};

type LeaveRow = Omit<LeaveRequestSummary, 'decidedAt' | 'createdAt'>
  & { decidedAt: Date | null; createdAt: Date };

const summary = (row: LeaveRow): LeaveRequestSummary => ({
  ...row,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

// Pending first: both lists are work lists, and the owner's queue is worthless
// if a decided request from last year sits above one waiting for an answer.
const pendingFirst = [
  sql`(${leaveRequest.status} = 'pending') desc`,
  desc(leaveRequest.startDate),
  desc(leaveRequest.id),
];

/** The employee's own request. `employee_id` comes from the session, never the body. */
export async function submitLeaveRequest(
  request: OwnerRequest,
  input: unknown,
): Promise<{ request: LeaveRequestSummary } | { error: LeaveError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = leaveInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const created = await withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx
      .insert(leaveRequest)
      .values({ businessId: access.businessId, employeeId: access.employeeId, ...parsed.data })
      .returning(columns);
    // Told in the transaction that created it, as a decision is: a request
    // no manager heard about only surfaces when someone opens the dashboard.
    await notifyLeaveRequested(tx, access.businessId, row, access.userId);
    return row;
  });
  return { request: summary(created) };
}

export async function listMyLeaveRequests(
  request: OwnerRequest,
): Promise<{ requests: LeaveRequestSummary[] } | { error: LeaveError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  const rows = await withTenantContext(access.businessId, (tx) => tx
    .select(columns)
    .from(leaveRequest)
    .where(and(
      eq(leaveRequest.businessId, access.businessId),
      eq(leaveRequest.employeeId, access.employeeId),
    ))
    .orderBy(...pendingFirst));
  return { requests: rows.map(summary) };
}

/**
 * Withdraws the employee's own request, whatever its status. `leave_status` has
 * no `cancelled` value, so a withdrawal removes the record; the linked
 * availability exception goes with it through the composite foreign key's
 * `on delete cascade`, which is what keeps cancelled leave from blocking the
 * generator (§3.3).
 */
export async function cancelLeaveRequest(
  request: OwnerRequest,
  leaveRequestId: string,
): Promise<{ request: LeaveRequestSummary } | { error: LeaveError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(leaveRequestId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const [removed] = await tx
      .delete(leaveRequest)
      .where(and(
        eq(leaveRequest.id, leaveRequestId),
        eq(leaveRequest.businessId, access.businessId),
        eq(leaveRequest.employeeId, access.employeeId),
      ))
      .returning(columns);
    if (!removed) return { error: 'not_found' as const };
    return { request: summary(removed) };
  });
}

/**
 * The approval queue of §3.9. Every request in the tenant for the owner; for a
 * location manager, the ones from people at a location they hold — approving
 * leave writes blocking availability, so the queue is scoped to the schedules
 * that blocking touches.
 */
export async function listLeaveRequests(
  request: OwnerRequest,
): Promise<{ requests: (LeaveRequestSummary & { canDecide: boolean })[] } | { error: LeaveError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  const rows = await withTenantContext(access.businessId, (tx) => tx
    .select({ ...columns, canDecide: access.role === 'owner' ? sql<boolean>`true` : sql<boolean>`${employee.userId} is distinct from ${access.userId}` })
    .from(leaveRequest)
    .innerJoin(employee, and(eq(employee.id, leaveRequest.employeeId), eq(employee.businessId, leaveRequest.businessId)))
    .where(and(
      eq(leaveRequest.businessId, access.businessId),
      employeeScope(access, leaveRequest.employeeId),
    ))
    .orderBy(...pendingFirst));
  return { requests: rows.map(row => ({ ...summary(row), canDecide: row.canDecide })) };
}

/**
 * What a decision does besides its status, shared by a decided request and
 * recorded leave. Approved leave is hard unavailability (§3.3), so approval
 * writes one blocking `availability_exception` per covered day and links it
 * to the request.
 *
 * The link is rebuilt on every decision rather than patched: declining a
 * request that was approved removes its block, and deciding twice cannot
 * double the rows.
 */
async function applyDecision(
  tx: Tx,
  businessId: string,
  decided: { id: string; employeeId: string; startDate: string; endDate: string; type: LeaveType },
  approve: boolean,
): Promise<void> {
  await tx.delete(availabilityException).where(and(
    eq(availabilityException.leaveRequestId, decided.id),
    eq(availabilityException.businessId, businessId),
  ));
  if (approve) {
    await tx.insert(availabilityException).values(
      datesBetween(decided.startDate, decided.endDate).map((exceptionDate) => ({
        businessId,
        employeeId: decided.employeeId,
        exceptionDate,
        isAvailable: false,
        kind: 'hard' as const,
        leaveRequestId: decided.id,
      })),
    );
  }
  // §3.7 "Leave request approved or declined → requesting employee", in the
  // transaction that decided it: a decision nobody was told about never
  // exists, and a failure here throws rather than returning.
  await notifyLeaveDecision(tx, businessId, {
    id: decided.id,
    employeeId: decided.employeeId,
    status: approve ? 'approved' : 'declined',
    startDate: decided.startDate,
    endDate: decided.endDate,
    type: decided.type,
  });
}

/** Approves or declines one request (§3.8). */
export async function decideLeaveRequest(
  request: OwnerRequest,
  leaveRequestId: string,
  input: unknown,
): Promise<{ request: LeaveRequestSummary } | { error: LeaveError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(leaveRequestId)) return { error: 'invalid_id' };
  const parsed = decisionInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const approve = parsed.data.decision === 'approve';

  return withTenantContext(access.businessId, async (tx) => {
    // The subject is checked before the decision, in the same transaction: a
    // request of this tenant that belongs to somebody else's location answers
    // `forbidden`, one of another tenant answers `not_found`.
    const [subject] = await tx
      .select({ employeeId: leaveRequest.employeeId, userId: employee.userId })
      .from(leaveRequest)
      .innerJoin(employee, and(eq(employee.id, leaveRequest.employeeId), eq(employee.businessId, leaveRequest.businessId)))
      .where(and(eq(leaveRequest.id, leaveRequestId), eq(leaveRequest.businessId, access.businessId)))
      .for('share', { of: employee });
    if (!subject) return { error: 'not_found' as const };
    const scope = await readableEmployee(tx, access, subject.employeeId);
    if (scope !== 'ok') return { error: scope };
    if (access.role === 'location_manager' && subject.userId === access.userId) return { error: 'forbidden' as const };

    const [decided] = await tx
      .update(leaveRequest)
      .set({
        status: approve ? 'approved' : 'declined',
        decidedByUserId: access.userId,
        decidedAt: new Date(),
      })
      .where(and(
        eq(leaveRequest.id, leaveRequestId),
        eq(leaveRequest.businessId, access.businessId),
      ))
      .returning(columns);
    if (!decided) return { error: 'not_found' as const };

    await applyDecision(tx, access.businessId, decided, approve);
    return { request: summary(decided) };
  });
}

/**
 * Leave an owner or the person's location manager records for them, such as
 * sick leave phoned in. It is saved approved with the recorder as
 * decider and then takes the approval's own step, so it blocks the same days
 * and tells the employee as an approval does (§3.2, §3.7). A location manager
 * cannot record their own leave, as they cannot approve it (§3.8).
 */
export async function recordLeave(
  request: OwnerRequest,
  employeeId: string,
  input: unknown,
): Promise<{ request: LeaveRequestSummary } | { error: LeaveError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = leaveInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    // Holds the person's row for update, so an erasure cannot commit between
    // this check and the leave written below.
    const scope = await readableEmployee(tx, access, employeeId);
    if (scope !== 'ok') return { error: scope };
    if (access.role === 'location_manager') {
      const [subject] = await tx.select({ userId: employee.userId }).from(employee)
        .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)));
      if (subject?.userId === access.userId) return { error: 'forbidden' as const };
    }

    const [recorded] = await tx
      .insert(leaveRequest)
      .values({
        businessId: access.businessId,
        employeeId,
        ...parsed.data,
        status: 'approved',
        decidedByUserId: access.userId,
        decidedAt: new Date(),
      })
      .returning(columns);
    await applyDecision(tx, access.businessId, recorded, true);
    return { request: summary(recorded) };
  });
}
