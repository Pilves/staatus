import { enqueueNewLocationCalendar, isManagedCalendarLocation } from '@/lib/jobs/calendar-access';
import { startPaidHoursSource } from '@/lib/owner/paid-hours-source';
import { and, asc, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { location, employeeLocation, schedulePeriod } from '../../db/schema/index';
import { locationScope, tenantStaffAccess } from '../auth/tenant-access';
import { locationInput, uuidPattern } from './input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../auth/owner-access';
import { recordLocationRemoval } from './managers';
import { isCalendarConfigured } from '../calendar/auth';

export type LocationSummary = { id: string; name: string; accountingPeriodWeeks: number | null; gcalCalendarId: string | null };
type LocationError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'referenced';

const columns = {
  id: location.id, name: location.name, accountingPeriodWeeks: location.accountingPeriodWeeks, gcalCalendarId: location.gcalCalendarId,
};

// A team calendar id is an address: `…@group.calendar.google.com`, or a plain
// Gmail address for a primary calendar (§3.5). Absent leaves the stored id
// alone, so a save from a platform without calendar credentials keeps it.
const locationWrite = locationInput.extend({
  gcalCalendarId: z.union([z.string().max(320), z.null()])
    .transform((value) => value?.trim() || null)
    .refine((value) => value === null || /^[^\s@\0]+@[^\s@\0]+\.[^\s@\0]+$/.test(value))
    .optional(),
});

/**
 * The service account an owner shares a location's calendar with, or null
 * when the platform has no calendar credentials. Only the email: the private
 * key never leaves the server environment.
 */
export function calendarServiceAccount(): string | null {
  return isCalendarConfigured() ? process.env.GOOGLE_CALENDAR_CLIENT_EMAIL ?? null : null;
}

/** The locations the caller may schedule: every one for an owner, the assigned ones for a manager (§3.6). */
export async function listLocations(request: OwnerRequest): Promise<{ locations: LocationSummary[] } | { error: LocationError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  const locations = await withTenantContext(access.businessId, (tx) => tx.select(columns).from(location)
    .where(and(eq(location.businessId, access.businessId), locationScope(access, location.id)))
    .orderBy(asc(location.name), asc(location.id)));
  return { locations };
}

export async function createLocation(request: OwnerRequest, input: unknown): Promise<{ location: LocationSummary } | { error: LocationError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = locationWrite.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const created = await withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.insert(location).values({ businessId: access.businessId, ...parsed.data }).returning(columns);
    await startPaidHoursSource(tx, access.businessId, row.id);
    await enqueueNewLocationCalendar(tx, access.businessId, row.id);
    return row;
  });
  return { location: created };
}

export async function updateLocation(request: OwnerRequest, locationId: string, input: unknown): Promise<{ location: LocationSummary } | { error: LocationError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };
  const parsed = locationWrite.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    // Lock the shared row before checking provisioning so a manual save cannot race creation.
    const [existing] = await tx.select(columns).from(location).where(and(eq(location.id, locationId), eq(location.businessId, access.businessId))).for('update');
    if (!existing) return { error: 'not_found' as const };
    if (parsed.data.gcalCalendarId !== undefined && parsed.data.gcalCalendarId !== existing.gcalCalendarId
      && await isManagedCalendarLocation(tx, access.businessId, locationId)) return { error: 'invalid_request' as const };
    const [updated] = await tx.update(location).set(parsed.data)
      .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId))).returning(columns);
    return { location: updated };
  });
}

export async function removeLocation(request: OwnerRequest, locationId: string): Promise<{ ok: true } | { error: LocationError; counts?: { employees: number; periods: number } }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    // Refuse if any employee is assigned to this location or any schedule period references it.
    const [empRef, periodRef] = await Promise.all([
      tx.select({ n: count() }).from(employeeLocation).where(eq(employeeLocation.locationId, locationId)),
      tx.select({ n: count() }).from(schedulePeriod)
        .where(and(eq(schedulePeriod.locationId, locationId), eq(schedulePeriod.businessId, access.businessId))),
    ]);
    const employees = empRef[0]?.n ?? 0;
    const periods = periodRef[0]?.n ?? 0;
    if (employees > 0 || periods > 0) return { error: 'referenced' as const, counts: { employees, periods } };
    // Its managers lose it in the cascade below: recorded first, as any change of their access is.
    if (!await recordLocationRemoval(tx, access.businessId, access.userId, locationId)) return { error: 'forbidden' as const };

    const [deleted] = await tx.delete(location)
      .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)))
      .returning({ id: location.id });
    return deleted ? { ok: true as const } : { error: 'not_found' as const };
  });
}
