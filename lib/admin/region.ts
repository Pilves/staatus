import { rescheduleCalendarDepartures } from '@/lib/jobs/calendar-access';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { business } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { isKnownJurisdiction, JURISDICTION_RULES } from '../../modules/scheduling/rules/jurisdiction';
import { upcomingShiftCount } from '../../modules/scheduling/server/periods';
import { adminAccessError, type AdminRequest, type BusinessSummary } from './businesses';

/**
 * A tenant's jurisdiction (labour law) and time zone (geography), set by the
 * business owner or the platform admin (ADR 0033, 0037). The two are
 * independent: a zone is never derived from a jurisdiction.
 */
export type BusinessRegion = { jurisdiction: string; timeZone: string };

export type RegionInputError = 'invalid_request' | 'unknown_jurisdiction' | 'invalid_time_zone';
type RegionError = { error: 'invalid_business_id' | RegionInputError | 'not_found' | 'unauthorized' | 'forbidden' };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const regionInput = z.object({ jurisdiction: z.string().max(8), timeZone: z.string().max(64) }).strict();
const businessColumns = { id: business.id, name: business.name, subdomain: business.subdomain };

export const jurisdictions = (): string[] => Object.keys(JURISDICTION_RULES);

/** An IANA name this runtime knows; the list is what the admin form offers. */
export const isTimeZone = (value: string): boolean => Intl.supportedValuesOf('timeZone').includes(value);

export async function getBusinessRegion(
  request: AdminRequest,
  businessId: string,
): Promise<{ region: BusinessRegion; upcomingShifts: number } | RegionError> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };

  return withTenantContext(businessId, async (tx) => {
    const [row] = await tx.select({ jurisdiction: business.jurisdiction, timeZone: business.timeZone })
      .from(business).where(eq(business.id, businessId));
    if (!row) return { error: 'not_found' as const };
    return { region: row, upcomingShifts: await upcomingShiftCount(tx, businessId) };
  });
}

/** The shape and the lists both the admin and the owner route accept. */
export function parseRegionInput(input: unknown): BusinessRegion | { error: RegionInputError } {
  const parsed = regionInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { jurisdiction, timeZone } = parsed.data;
  if (!isKnownJurisdiction(jurisdiction)) return { error: 'unknown_jurisdiction' };
  if (!isTimeZone(timeZone)) return { error: 'invalid_time_zone' };
  return { jurisdiction, timeZone };
}

/** Writes a validated region inside the caller's tenant transaction. */
export async function writeRegion(
  tx: Tx,
  businessId: string,
  { jurisdiction, timeZone }: BusinessRegion,
): Promise<{ business: BusinessSummary; region: BusinessRegion } | { error: 'invalid_time_zone' | 'not_found' }> {
  // Every zone is used by SQL `at time zone` too (generator, ops script), so
  // one ICU knows and the database's tz data does not would break a run.
  const known = await tx.execute(sql`select 1 from pg_timezone_names where name = ${timeZone}`);
  if (known.rows.length === 0) return { error: 'invalid_time_zone' as const };
  // Stored instants do not move: shifts already written keep their absolute
  // times, which is why the admin form warns and a correction is an ops step
  // (the project documentation).
  const [previous] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, businessId));
  const [updated] = await tx.update(business)
    .set({ jurisdiction, timeZone, updatedAt: new Date() })
    .where(eq(business.id, businessId))
    .returning(businessColumns);
  if (!updated) return { error: 'not_found' as const };
  if (previous?.timeZone !== timeZone) await rescheduleCalendarDepartures(tx, businessId);
  return { business: updated, region: { jurisdiction, timeZone } };
}

export async function setBusinessRegion(
  request: AdminRequest,
  businessId: string,
  input: unknown,
): Promise<{ business: BusinessSummary; region: BusinessRegion } | RegionError> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };
  const region = parseRegionInput(input);
  if ('error' in region) return region;
  return withTenantContext(businessId, (tx) => writeRegion(tx, businessId, region));
}
