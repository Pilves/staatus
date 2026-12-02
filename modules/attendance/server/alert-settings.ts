import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { alertSetting, location } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import {
  inLocationScope,
  locationScope,
  tenantStaffAccess,
  type OwnerAccessError,
  type OwnerRequest,
} from '../../../lib/auth/tenant-access';
import { uuidPattern } from '../../../lib/people/input';
import { requireAttendanceEnabled } from './module-gate';

/**
 * Manager attendance alerts, per location. The owner switches any
 * location's, a location manager only their own; both read only the
 * locations they hold. Alerts are Attendance extras (ADR 0051), so every read
 * and write is behind the attendance grant or entitlement.
 */
export type AlertSettings = {
  noClockIn: boolean;
  /** Minutes after a shift's start with no clock-in. */
  noClockInMinutes: number;
  autoClosed: boolean;
  timeDiffers: boolean;
  /** Minutes late, early or over before a finished day differs enough to tell. */
  timeDiffersMinutes: number;
  unscheduled: boolean;
  employeeEdit: boolean;
};

/** The owner's decision of 2026-10-27, and the column defaults of `attendance.alert_setting`. */
export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  noClockIn: true,
  noClockInMinutes: 15,
  autoClosed: true,
  timeDiffers: false,
  timeDiffersMinutes: 15,
  unscheduled: false,
  employeeEdit: false,
};

/**
 * The day view waits five minutes (its grace) before a missing clock-in and a
 * quarter of an hour before an overrun is a reason (`components/attention.ts`),
 * so the minimums keep an alert from firing on a row the day view does not flag.
 */
const settingsInput = z.object({
  locationId: z.string().regex(uuidPattern),
  noClockIn: z.boolean(),
  noClockInMinutes: z.number().int().min(5).max(240),
  autoClosed: z.boolean(),
  timeDiffers: z.boolean(),
  timeDiffersMinutes: z.number().int().min(15).max(240),
  unscheduled: z.boolean(),
  employeeEdit: z.boolean(),
}).strict();

export type AlertSettingsError = OwnerAccessError | 'invalid_request' | 'attendance_disabled' | 'subscription_required';

export type LocationAlertSettings = { locationId: string; name: string; settings: AlertSettings };

const columns = {
  noClockIn: alertSetting.noClockIn,
  noClockInMinutes: alertSetting.noClockInMinutes,
  autoClosed: alertSetting.autoClosed,
  timeDiffers: alertSetting.timeDiffers,
  timeDiffersMinutes: alertSetting.timeDiffersMinutes,
  unscheduled: alertSetting.unscheduled,
  employeeEdit: alertSetting.employeeEdit,
};

/** Every stored location's settings in this tenant, for the scan; a location without a row takes the defaults. */
export async function alertSettingsByLocation(tx: Tx, businessId: string): Promise<Map<string, AlertSettings>> {
  const rows = await tx.select({ locationId: alertSetting.locationId, ...columns }).from(alertSetting)
    .where(eq(alertSetting.businessId, businessId));
  return new Map(rows.map(({ locationId, ...settings }) => [locationId, settings]));
}

/** The caller's locations, by name, each with its alert settings. */
export async function readAlertSettings(
  request: OwnerRequest,
): Promise<{ locations: LocationAlertSettings[] } | { error: AlertSettingsError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const places = await tx.select({ locationId: location.id, name: location.name }).from(location)
      .where(and(eq(location.businessId, access.businessId), locationScope(access, location.id)))
      .orderBy(asc(location.name), asc(location.id));
    const stored = await alertSettingsByLocation(tx, access.businessId);
    return {
      locations: places.map((place) => ({ ...place, settings: stored.get(place.locationId) ?? DEFAULT_ALERT_SETTINGS })),
    };
  });
}

/** Replaces one location's switches. A location outside a manager's scope is `forbidden`, another tenant's `not_found`. */
export async function saveAlertSettings(
  request: OwnerRequest,
  body: unknown,
): Promise<{ settings: AlertSettings } | { error: AlertSettingsError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = settingsInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { locationId, ...settings } = parsed.data;
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const [place] = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)));
    if (!place) return { error: 'not_found' as const };
    await tx.insert(alertSetting).values({ businessId: access.businessId, locationId, ...settings })
      .onConflictDoUpdate({
        target: [alertSetting.businessId, alertSetting.locationId],
        set: { ...settings, updatedAt: sql`now()` },
      });
    return { settings };
  });
}
