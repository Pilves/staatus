import { and, desc, eq, lte } from 'drizzle-orm';
import { business, location, paidHoursSourceChange } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { localParts } from '@/modules/scheduling/rules/zoned';

export type PaidHoursSource = 'schedule' | 'clock-ins';
export type PaidHoursSources = Record<string, PaidHoursSource>;

/** Payroll passes period.from; phone clocks pass today in the tenant's zone. */
export async function paidHoursSource(tx: Tx, businessId: string, locationId: string, date: string): Promise<PaidHoursSource> {
  const [row] = await tx.select({ source: paidHoursSourceChange.source }).from(paidHoursSourceChange)
    .where(and(eq(paidHoursSourceChange.businessId, businessId), eq(paidHoursSourceChange.locationId, locationId), lte(paidHoursSourceChange.effectiveFrom, date)))
    .orderBy(desc(paidHoursSourceChange.effectiveFrom)).limit(1);
  return row?.source === 'clock-ins' ? 'clock-ins' : 'schedule';
}

/** One export window uses its start date consistently at every location. */
export async function paidHoursSources(tx: Tx, businessId: string, date: string): Promise<PaidHoursSources> {
  const places = await tx.select({ id: location.id }).from(location).where(eq(location.businessId, businessId));
  return Object.fromEntries(await Promise.all(places.map(async ({ id }) => [id, await paidHoursSource(tx, businessId, id, date)])));
}

/**
 * A new location starts, from the beginning like the migration's baseline, on
 * the source every other location has in effect today (tenant zone); when they
 * differ or there are none, on schedule (ADR 0051). Pending changes are not copied.
 */
export async function startPaidHoursSource(tx: Tx, businessId: string, locationId: string): Promise<void> {
  const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, businessId));
  const today = localParts(new Date(), tenant?.timeZone ?? 'UTC').date;
  const others = Object.entries(await paidHoursSources(tx, businessId, today)).filter(([id]) => id !== locationId).map(([, source]) => source);
  const source = others.length > 0 && others.every((s) => s === 'clock-ins') ? 'clock-ins' : 'schedule';
  await tx.insert(paidHoursSourceChange).values({ businessId, locationId, effectiveFrom: '0001-01-01', source });
}
