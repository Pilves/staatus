import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import type { Tx } from '@/db/tx';
import { availabilityException, availabilityTemplate, weekdayPreference, employee, employeeLocation, leaveRequest, location, schedulePeriod } from '@/db/schema';
import { inLocationScope, tenantStaffAccess, type OwnerRequest } from './access';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { addDays, DAY_MS } from '@/lib/dates';
import type { BuilderAvailability } from './builder-view';

/** Minimal availability context for this period's venue roster. Never expose leave type or note. */
export async function getBuilderAvailability(request: OwnerRequest, periodId: string): Promise<{ availability: BuilderAvailability[] } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  return withTenantContext(access.businessId, async tx => {
    const [period] = await tx.select({ locationId: schedulePeriod.locationId, from: schedulePeriod.startDate, to: schedulePeriod.endDate }).from(schedulePeriod)
      .where(and(eq(schedulePeriod.businessId, access.businessId), eq(schedulePeriod.id, periodId)));
    if (!period) return { error: 'not_found' };
    if (!inLocationScope(access, period.locationId)) return { error: 'forbidden' };
    return readAvailability(tx, access.businessId, period.locationId, addDays(period.from, -1), addDays(period.to, 1));
  });
}

/** Calendar context for the venue's viewed dates, including adjacent-day carry-over. */
export async function getBuilderAvailabilityRange(request: OwnerRequest, locationId: string, from: string, to: string): Promise<{ availability: BuilderAvailability[] } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };
  if (!isoDateValue.safeParse(from).success || !isoDateValue.safeParse(to).success || from > to) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async tx => {
    const [venue] = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.businessId, access.businessId), eq(location.id, locationId)));
    if (!venue) return { error: 'not_found' };
    if (!inLocationScope(access, locationId)) return { error: 'forbidden' };
    return readAvailability(tx, access.businessId, locationId, addDays(from, -1), addDays(to, 1));
  });
}

async function readAvailability(tx: Tx, businessId: string, locationId: string, from: string, to: string): Promise<{ availability: BuilderAvailability[] }> {
  const people = await tx.select({ id: employee.id }).from(employee)
    .innerJoin(employeeLocation, and(eq(employeeLocation.employeeId, employee.id), eq(employeeLocation.businessId, employee.businessId)))
    .where(and(eq(employee.businessId, businessId), isNull(employee.erasedAt), eq(employeeLocation.locationId, locationId)));
  const ids = people.map(p => p.id);
  if (!ids.length) return { availability: [] };
  const templates = await tx.select({ employeeId: availabilityTemplate.employeeId, weekday: availabilityTemplate.weekday, start: availabilityTemplate.startTime, end: availabilityTemplate.endTime, kind: availabilityTemplate.kind }).from(availabilityTemplate)
    .where(and(eq(availabilityTemplate.businessId, businessId), inArray(availabilityTemplate.employeeId, ids)));
  const exceptions = await tx.select({ employeeId: availabilityException.employeeId, date: availabilityException.exceptionDate, isAvailable: availabilityException.isAvailable, start: availabilityException.startTime, end: availabilityException.endTime, kind: availabilityException.kind, setByEmployee: availabilityException.setByEmployee, leaveId: availabilityException.leaveRequestId }).from(availabilityException)
    .where(and(eq(availabilityException.businessId, businessId), inArray(availabilityException.employeeId, ids), gte(availabilityException.exceptionDate, from), lte(availabilityException.exceptionDate, to)));
  const weekdays = await tx.select().from(weekdayPreference).where(and(eq(weekdayPreference.businessId, businessId), inArray(weekdayPreference.employeeId, ids)));
  const pending = await tx.select({ employeeId: leaveRequest.employeeId, from: leaveRequest.startDate, to: leaveRequest.endDate, startTime: leaveRequest.startTime, endTime: leaveRequest.endTime }).from(leaveRequest)
    .where(and(eq(leaveRequest.businessId, businessId), inArray(leaveRequest.employeeId, ids), eq(leaveRequest.status, 'pending'), lte(leaveRequest.startDate, to), gte(leaveRequest.endDate, from)));
  const minutes = (s: string) => Number(s.slice(0,2))*60+Number(s.slice(3,5));
  return { availability: ids.map(employeeId => ({ employeeId,
    templates: templates.filter(t => t.employeeId === employeeId).map(t => ({ weekday: t.weekday, startMinutes: minutes(t.start), endMinutes: minutes(t.end), kind: t.kind })),
    exceptions: [...exceptions.filter(e => e.employeeId === employeeId).map(e => ({ date: e.date, isAvailable: e.isAvailable, startMinutes: e.start === null ? null : minutes(e.start), endMinutes: e.end === null ? null : minutes(e.end), kind: e.kind, approvedLeave: e.leaveId !== null, setByEmployee: e.setByEmployee })),
      ...Array.from({ length: Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1 }, (_, i) => addDays(from, i)).filter(date => weekdays.some(w => w.employeeId === employeeId && w.choice === 'cannot' && w.weekday === (new Date(date + 'T12:00:00Z').getUTCDay() || 7))).map(date => ({ date, isAvailable: false, startMinutes: null, endMinutes: null, kind: 'hard' as const, approvedLeave: false, cannot: true }))],
    pending: pending.filter(p => p.employeeId === employeeId).map(({ from, to, startTime, endTime }) => ({ from, to, startTime: startTime?.slice(0,5) ?? null, endTime: endTime?.slice(0,5) ?? null })),
  })) };
}
