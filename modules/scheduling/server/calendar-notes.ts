import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { calendarDayNote, location } from '@/db/schema';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { tenantStaffAccess, inLocationScope, type OwnerRequest } from './access';
const uuid = z.string().regex(uuidPattern);
const dayInput = z.object({ venue: uuid, date: isoDateValue }).strict();
const createInput = dayInput.extend({ id: uuid, body: z.string().trim().min(1).max(2000) });
export type CalendarNote = { id: string; body: string; createdAt: string };
const serialize = (row: typeof calendarDayNote.$inferSelect): CalendarNote => ({ id: row.id, body: row.body, createdAt: row.createdAt.toISOString() });

export async function readCalendarNotes(request: OwnerRequest, input: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = dayInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const { venue, date } = parsed.data;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' } as const;
  return withTenantContext(access.businessId, async tx => {
    const [owned] = await tx.select({ id: location.id }).from(location).where(and(eq(location.businessId, access.businessId), eq(location.id, venue)));
    if (!owned) return { error: 'not_found' } as const;
    const rows = await tx.select().from(calendarDayNote).where(and(eq(calendarDayNote.businessId, access.businessId), eq(calendarDayNote.locationId, venue), eq(calendarDayNote.date, date))).orderBy(desc(calendarDayNote.createdAt), desc(calendarDayNote.id));
    return { notes: rows.map(serialize) };
  });
}

/** Append only. The client request id makes retries safe after a lost response. */
export async function createCalendarNote(request: OwnerRequest, input: unknown) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = createInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const v = parsed.data;
  if (!inLocationScope(access, v.venue)) return { error: 'forbidden' } as const;
  return withTenantContext(access.businessId, async tx => {
    const [owned] = await tx.select({ id: location.id }).from(location).where(and(eq(location.businessId, access.businessId), eq(location.id, v.venue)));
    if (!owned) return { error: 'not_found' } as const;
    const [added] = await tx.insert(calendarDayNote).values({ id: v.id, businessId: access.businessId, locationId: v.venue, date: v.date, body: v.body, authorUserId: access.userId }).onConflictDoNothing().returning();
    const [existing] = added ? [added] : await tx.select().from(calendarDayNote).where(and(eq(calendarDayNote.businessId, access.businessId), eq(calendarDayNote.id, v.id)));
    if (!existing || existing.locationId !== v.venue || existing.date !== v.date || existing.body !== v.body || existing.authorUserId !== access.userId) return { error: 'invalid_request' } as const;
    return { note: serialize(existing) };
  });
}
