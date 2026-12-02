import { count, eq } from 'drizzle-orm';
import { business, location } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { effectiveCalendarDisplay, isCalendarDisplay, type CalendarDisplay } from './calendar-display';

/** Read inside the caller's tenant context. */
export async function readCalendarDisplay(tx: Tx, businessId: string): Promise<{ stored: CalendarDisplay; locations: number; effective: CalendarDisplay }> {
  const [row] = await tx.select({ stored: business.calendarDisplay }).from(business).where(eq(business.id, businessId));
  const [{ locations }] = await tx.select({ locations: count() }).from(location).where(eq(location.businessId, businessId));
  const stored = isCalendarDisplay(row?.stored) ? row.stored : 'times';
  return { stored, locations, effective: effectiveCalendarDisplay(stored, locations) };
}
