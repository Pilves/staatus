import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { enqueueCalendarSync } from '../jobs/scheduling-publish';
import { withTenantContext } from '../../../db/client';
import { employee, employeeLocation, location, user } from '../../../db/schema/index';
import { enqueueCalendarAccess } from '../../../lib/jobs/calendar-access';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import type { OwnerRequest } from '@/modules/scheduling/server/access';

/**
 * How Google Calendar is used for the signed-in employee (§3.5, §3.8): off,
 * a guest on their own shifts, or a reader of their locations' team
 * calendars. Authority is `employeeAccess`, so the row is always the
 * session's own. Google itself is only ever reached from the worker: a save
 * enqueues `scheduling-calendar-access` and returns.
 */

export const CALENDAR_MODES = ['off', 'own', 'team'] as const;
export type CalendarMode = (typeof CALENDAR_MODES)[number];
export type CalendarPreference = {
  privateCalendar?: { calendarId: string | null; status: string };
  mode: CalendarMode;
  email: string | null;
  /** Prefills the address; the employee may change it. */
  loginEmail: string | null;
  /** The employee's locations whose team calendar is linked. */
  calendars: { name: string; calendarId: string }[];
};
export type CalendarPreferenceError = EmployeeAccessError | 'invalid_request';

// Same address rule as the owner's forms (`lib/people/input.ts`), normalised
// so a revoke matches the grant it undoes.
const address = z.string().trim().toLowerCase().max(320).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
const calendarSchema = z.object({
  mode: z.enum(CALENDAR_MODES),
  email: address.optional(),
}).strict().refine((body) => body.mode === 'off' || body.email !== undefined);

export async function readMyCalendar(
  request: OwnerRequest,
): Promise<{ calendar: CalendarPreference } | { error: CalendarPreferenceError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.select({ mode: employee.calendarMode, email: employee.gcalEmail, loginEmail: user.email })
      .from(employee)
      .leftJoin(user, eq(user.id, employee.userId))
      .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
      .limit(1);
    if (!row) return { error: 'not_found' as const };
    const calendars = await tx.select({ name: location.name, calendarId: location.gcalCalendarId })
      .from(employeeLocation)
      .innerJoin(location, and(eq(location.id, employeeLocation.locationId), eq(location.businessId, employeeLocation.businessId)))
      .where(and(
        eq(employeeLocation.employeeId, access.employeeId),
        eq(employeeLocation.businessId, access.businessId),
        isNotNull(location.gcalCalendarId),
      ))
      .orderBy(asc(location.name));
    const personal = (await tx.execute(sql`select calendar_id,status,sync_status from scheduling.google_calendar_employee
      where business_id=${access.businessId} and employee_id=${access.employeeId}`)).rows[0];
    const connection = (await tx.execute(sql`select status from scheduling.google_calendar_connection where business_id=${access.businessId}`)).rows[0];
    const privateCalendar = { calendarId: personal?.calendar_id ? String(personal.calendar_id) : null,
      status: connection?.status !== 'connected' ? 'connect_required' : personal?.status === 'uncertain' ? 'uncertain'
        : personal?.sync_status === 'failed' || personal?.status === 'failed' ? 'failed'
        : personal?.status === 'ready' && personal?.sync_status === 'idle' ? 'ready' : 'pending' };
    return { calendar: { ...row, privateCalendar, calendars: calendars.map((c) => ({ name: c.name, calendarId: c.calendarId! })) } };
  });
}

export async function saveMyCalendar(
  request: OwnerRequest,
  body: unknown,
): Promise<{ calendar: { mode: CalendarMode; email: string | null } } | { error: CalendarPreferenceError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = calendarSchema.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { mode } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    // Before the write: the job revokes whatever the old state granted.
    await enqueueCalendarAccess(tx, access.businessId, access.employeeId, mode !== 'off');
    const [row] = await tx.update(employee)
      .set({ calendarMode: mode, gcalEmail: mode === 'off' ? null : parsed.data.email })
      .where(and(eq(employee.id, access.employeeId), eq(employee.businessId, access.businessId)))
      .returning({ mode: employee.calendarMode, email: employee.gcalEmail });
    if (!row) return { error: 'not_found' as const };
    const periods = await tx.execute(sql`select distinct p.id from scheduling.schedule_period p
      join scheduling.shift s on s.period_id=p.id and s.business_id=p.business_id
      join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id
      where p.business_id=${access.businessId} and p.status='published' and a.employee_id=${access.employeeId}`);
    await tx.execute(sql`update scheduling.calendar_sync c set sync_status='pending'
      from scheduling.shift_assignment a where c.business_id=${access.businessId}
      and a.business_id=c.business_id and a.shift_id=c.shift_id and a.employee_id=${access.employeeId}`);
    for (const period of periods.rows) await enqueueCalendarSync(tx, { businessId: access.businessId, periodId: String(period.id) });
    return { calendar: row };
  });
}
