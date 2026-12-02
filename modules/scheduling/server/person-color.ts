import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { employee } from '@/db/schema';
import { uuidPattern } from '@/lib/people/input';
import { isPersonColor, type PersonColor } from '@/lib/people/person-color';
import { CALENDAR_ACCESS_QUEUE } from '@/lib/jobs/calendar-access';
import { enqueueJob } from '@/lib/jobs/enqueue';
import { enqueueCalendarSync } from '../jobs/scheduling-publish';
import { readableRetainedEmployee, tenantStaffAccess, type OwnerRequest } from './access';

const inputSchema = z.object({ color: z.string().refine(isPersonColor).nullable() }).strict();

export async function getPersonColor(request: OwnerRequest, employeeId: string) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' as const };
  return withTenantContext(access.businessId, async (tx) => {
    const readable = await readableRetainedEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const [row] = await tx.select({ color: employee.color }).from(employee)
      .where(and(eq(employee.businessId, access.businessId), eq(employee.id, employeeId)));
    if (!row) return { error: 'not_found' as const };
    return { color: isPersonColor(row.color) ? row.color : null };
  });
}

/**
 * The owner's pick of a person's colour. Google learns it from the
 * syncs queued here, in the same transaction: each published period that
 * already has one of this person's shifts on a team calendar, and their
 * private calendar if they have one. Those syncs patch the existing events
 * (`calendar_sync.gcal_color_id`, `employee_calendar_event.color_id` tell them
 * what changed) and never recreate one.
 */
export async function savePersonColor(request: OwnerRequest, employeeId: string, input: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' as const };
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' as const };
  const color = parsed.data.color as PersonColor | null;
  const { businessId } = access;

  return withTenantContext(businessId, async (tx) => {
    const readable = await readableRetainedEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    const [current] = await tx.select({ color: employee.color, erasedAt: employee.erasedAt }).from(employee)
      .where(and(eq(employee.businessId, businessId), eq(employee.id, employeeId))).for('update');
    if (!current) return { error: 'not_found' as const };
    // An erased record is closed for edits (§2.5), like every other person field.
    if (current.erasedAt) return { error: 'erased' as const };
    if (current.color === color) return { color };
    await tx.update(employee).set({ color })
      .where(and(eq(employee.businessId, businessId), eq(employee.id, employeeId)));

    const periods = await tx.execute(sql`
      select distinct s.period_id
      from scheduling.calendar_sync c
      join scheduling.shift s on s.id = c.shift_id and s.business_id = c.business_id
      join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      where c.business_id = ${businessId} and a.employee_id = ${employeeId} and p.status = 'published'
    `);
    for (const row of periods.rows) await enqueueCalendarSync(tx, { businessId, periodId: String(row.period_id) });
    const personal = await tx.execute(sql`
      select 1 from scheduling.google_calendar_employee
      where business_id = ${businessId} and employee_id = ${employeeId} and calendar_id is not null
    `);
    if (personal.rows.length) await enqueueJob(tx, CALENDAR_ACCESS_QUEUE, { businessId, employeeId });
    return { color };
  });
}
