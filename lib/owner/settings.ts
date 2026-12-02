import { nextPaidHoursDate } from '@/modules/scheduling/server/payroll/source-read';
import { paidHoursSource, type PaidHoursSource } from './paid-hours-source';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, withTenantContext } from '../../db/client';
import { business, location, paidHoursSourceChange } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { parseRegionInput, writeRegion, type BusinessRegion, type RegionInputError } from '../admin/region';
import { tenantStaffAccess } from '../auth/tenant-access';
import { ownerAccess, type OwnerRequest } from '../auth/owner-access';
import { deriveAccent } from '../theme/accent';
import { isCalendarDisplay, type CalendarDisplay } from './calendar-display';
import { readCalendarDisplay } from './calendar-display-read';
import { removeLogo, saveLogo, type LogoErrorCode } from '../branding/logo';
import { hoursBasisOf, isHoursBasis, type HoursBasis } from '../people/hours-basis';

// Owner-scoped accent and logo writes. The owner can update their own
// business's branding; admin keeps its own copy of the same routes.

type OwnerAccessError = 'not_found' | 'unauthorized' | 'forbidden';

type AccentResult =
  | { source: string; light: { accent: string; on: string }; dark: { accent: string; on: string } }
  | { error: OwnerAccessError | 'invalid_request' | 'invalid_hex' };

type LogoResult =
  | { logoUrl: string | null }
  | { error: LogoErrorCode | OwnerAccessError };

export async function setOwnerAccent(request: OwnerRequest, input: unknown): Promise<AccentResult> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };

  if (typeof input !== 'object' || input === null || typeof (input as Record<string, unknown>).accentColor !== 'string') {
    return { error: 'invalid_request' };
  }
  const { accentColor } = input as { accentColor: string };
  const derived = deriveAccent(accentColor);
  if (!derived.ok) return { error: 'invalid_hex' };

  // `business` has no RLS (tenant root, §2.1). The owner's businessId is
  // resolved from the validated session + host, so this can only update their
  // own row.
  const [updated] = await db
    .update(business)
    .set({ accentColor: derived.palette.source, updatedAt: new Date() })
    .where(eq(business.id, access.businessId))
    .returning({ id: business.id });
  if (!updated) return { error: 'not_found' };

  return {
    source: derived.palette.source,
    light: { accent: derived.palette.light.accent, on: derived.palette.light.on },
    dark: { accent: derived.palette.dark.accent, on: derived.palette.dark.on },
  };
}

export async function setOwnerLogo(request: OwnerRequest, file: unknown): Promise<LogoResult> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };

  const result = await saveLogo(access.businessId, file);
  return 'error' in result ? result : { logoUrl: result.logoUrl };
}

export async function clearOwnerLogo(request: OwnerRequest): Promise<LogoResult> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };

  const result = await removeLogo(access.businessId);
  return 'error' in result ? result : { logoUrl: result.logoUrl };
}

// Region (ADR 0037): the owner chooses jurisdiction and time zone. The zone
// is locked while any shift or clock-in belongs to a pay period that is not
// closed: payroll reads its dates, night and holiday hours on the zone, so
// moving it would silently change a period still to be paid, and every future
// shift would land on the wrong clock. The correction is an ops step
// (the project documentation), so the owner is told to close the
// periods or contact support instead. Jurisdiction stays editable: payroll
// ignores a pay policy or tax profile saved under another jurisdiction, so a
// switch falls back to the new country's defaults without any row being touched.

export type OwnerRegion = { region: BusinessRegion; timeZoneLocked: boolean };

type RegionResult =
  | { business: { id: string }; region: BusinessRegion }
  | { error: OwnerAccessError | RegionInputError | 'time_zone_locked' };

// The pay periods are the ones the payroll page lists (published, current
// schedule periods read as the location's accounting window ending on their
// last day, ADR 0023; PostgreSQL clamps the month like `accountingDates`),
// read on the tenant's clock, and closed when `scheduling.payroll_period` says
// so (ADR 0041). Locked when any of these holds:
// - a shift, of any status, has not started;
// - a shift or a time entry overlaps a period of its location that is not
//   closed;
// - a shift or a time entry overlaps no period of its location at all (a
//   schedule not yet published, attendance without one) and ended within the
//   location's longest window plus a day: it may still be paid in a period
//   nobody can close yet, so the  window stays for it alone.
// Time entries count whatever the attendance access: payroll reads them again
// when clock-ins are selected as the paid-hours source. An open entry has not ended.
async function timeZoneLocked(tx: Tx, businessId: string, timeZone: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    with listed as (
      select distinct p.location_id, p.end_date as period_to,
        ((p.end_date + 1) - coalesce(make_interval(weeks => l.accounting_period_weeks), interval '1 month'))::date as period_from
      from scheduling.schedule_period p
      join public.location l on l.id = p.location_id and l.business_id = p.business_id
      where p.business_id = ${businessId} and p.status = 'published'
        and not exists (
          select 1 from scheduling.schedule_period n
          where n.previous_version_id = p.id and n.business_id = p.business_id and n.status = 'published'
        )
    ), windows as (
      select w.location_id,
        (w.period_from::timestamp at time zone ${timeZone}) as starts_at,
        ((w.period_to + 1)::timestamp at time zone ${timeZone}) as ends_at,
        exists (
          select 1 from scheduling.payroll_period r
          where r.business_id = ${businessId} and r.location_id = w.location_id
            and r.period_from = w.period_from and r.period_to = w.period_to and r.closed_at is not null
        ) as closed
      from listed w
    ), work as (
      select s.location_id, lower(s.time_range) as starts_at, upper(s.time_range) as ends_at
      from scheduling.shift s where s.business_id = ${businessId}
      union all
      select e.location_id, e.clocked_in_at, coalesce(e.clocked_out_at, 'infinity')
      from attendance.time_entry e where e.business_id = ${businessId}
    )
    select 1 from work
      left join public.location l on l.id = work.location_id and l.business_id = ${businessId}
    where work.starts_at > now()
      or exists (
        select 1 from windows x
        where x.location_id = work.location_id and not x.closed and x.starts_at < work.ends_at and x.ends_at > work.starts_at
      )
      or (
        not exists (
          select 1 from windows x
          where x.location_id = work.location_id and x.starts_at < work.ends_at and x.ends_at > work.starts_at
        )
        and work.ends_at > now() - make_interval(days => coalesce(l.accounting_period_weeks * 7, 31) + 1)
      )
    limit 1
  `);
  return rows.length > 0;
}

export async function getOwnerRegion(request: OwnerRequest): Promise<OwnerRegion | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.select({ jurisdiction: business.jurisdiction, timeZone: business.timeZone })
      .from(business).where(eq(business.id, access.businessId));
    if (!row) return { error: 'not_found' as const };
    return { region: row, timeZoneLocked: await timeZoneLocked(tx, access.businessId, row.timeZone) };
  });
}

export async function setOwnerRegion(request: OwnerRequest, input: unknown): Promise<RegionResult> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  const region = parseRegionInput(input);
  if ('error' in region) return region;
  return withTenantContext(access.businessId, async (tx) => {
    // A shift or clock-in insert holds a key-share lock on the business row
    // until it commits, and so does a payroll close or reopen (ADR 0041), so
    // `for update` waits for one in flight and blocks new ones until this
    // commits: none can slip in between the check and the write.
    const [current] = await tx.select({ timeZone: business.timeZone }).from(business)
      .where(eq(business.id, access.businessId)).for('update');
    if (!current) return { error: 'not_found' as const };
    if (current.timeZone !== region.timeZone && await timeZoneLocked(tx, access.businessId, current.timeZone)) return { error: 'time_zone_locked' as const };
    return writeRegion(tx, access.businessId, region);
  });
}

// Calendar display: how a shift reads in the owner's, the managers'
// and the employees' calendars. Only the owner sets it; it applies while the
// business has one location (lib/owner/calendar-display.ts).

type CalendarDisplayResult =
  | { calendarDisplay: CalendarDisplay }
  | { error: OwnerAccessError | 'invalid_request' };

export async function getOwnerCalendarDisplay(request: OwnerRequest): Promise<{ calendarDisplay: CalendarDisplay; locations: number } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  const read = await withTenantContext(access.businessId, (tx) => readCalendarDisplay(tx, access.businessId));
  return { calendarDisplay: read.stored, locations: read.locations };
}

export async function setOwnerCalendarDisplay(request: OwnerRequest, input: unknown): Promise<CalendarDisplayResult> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  const value = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).calendarDisplay : undefined;
  if (!isCalendarDisplay(value)) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.update(business).set({ calendarDisplay: value, updatedAt: new Date() })
      .where(eq(business.id, access.businessId)).returning({ id: business.id });
    return row ? { calendarDisplay: value } : { error: 'not_found' as const };
  });
}

// Hours basis (ADR 0045): whether people's hours limits and agreed
// hours count a week or a calendar month. A switch converts every stored figure by an
// average month (52 / 12 weeks) and rounds to the hour, so 40 h a week reads
// 173 h a month and back; the ceilings of the two bases map onto each other.
// The update takes every employee row of the business, so it waits for a
// generator run's share lock on its candidate pool and orders before or after it.

// A location manager reads it too: they enter people's hours on this basis.
export async function getOwnerHoursBasis(request: OwnerRequest): Promise<{ hoursBasis: HoursBasis } | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return { error: access.error };
  const [row] = await withTenantContext(access.businessId, (tx) =>
    tx.select({ hoursBasis: business.hoursBasis }).from(business).where(eq(business.id, access.businessId)));
  return row ? { hoursBasis: hoursBasisOf(row.hoursBasis) } : { error: 'not_found' };
}

export async function setOwnerHoursBasis(request: OwnerRequest, input: unknown): Promise<{ hoursBasis: HoursBasis } | { error: OwnerAccessError | 'invalid_request' }> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  const value = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).hoursBasis : undefined;
  if (!isHoursBasis(value)) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    // Serialises with an employee write's share lock (`assertReferences`), so
    // no limit is checked in one basis and stored in the other.
    const [current] = await tx.select({ hoursBasis: business.hoursBasis }).from(business)
      .where(eq(business.id, access.businessId)).for('update');
    if (!current) return { error: 'not_found' as const };
    if (hoursBasisOf(current.hoursBasis) === value) return { hoursBasis: value };
    const factor = value === 'month' ? '52.0 / 12' : '12.0 / 52';
    await tx.execute(sql`
      update public.employee set
        min_weekly_hours = round(min_weekly_hours * ${sql.raw(factor)})::int,
        max_weekly_hours = round(max_weekly_hours * ${sql.raw(factor)})::int,
        -- Agreed hours keep their half-hour steps.
        contract_weekly_hours = round(contract_weekly_hours * ${sql.raw(factor)} * 2) / 2,
        -- GREATEST skips a null, so the floor of 1 (the wish's CHECK) must not see one.
        desired_weekly_hours = case when desired_weekly_hours is not null
          then greatest(1, round(desired_weekly_hours * ${sql.raw(factor)}))::int end
      where business_id = ${access.businessId}
    `);
    await tx.update(business).set({ hoursBasis: value, updatedAt: new Date() }).where(eq(business.id, access.businessId));
    return { hoursBasis: value };
  });
}

export type LocationPaidHoursSource = {
  locationId: string; name: string; source: PaidHoursSource;
  pending: { source: PaidHoursSource; effectiveFrom: string } | null;
};

async function readPaidHoursLocations(tx: Tx, businessId: string): Promise<LocationPaidHoursSource[]> {
  const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, businessId));
  const today = localParts(new Date(), tenant?.timeZone ?? 'UTC').date;
  const places = await tx.select({ id: location.id, name: location.name }).from(location).where(eq(location.businessId, businessId)).orderBy(asc(location.name), asc(location.id));
  return Promise.all(places.map(async (place) => {
    const [pending] = await tx.select({ source: paidHoursSourceChange.source, effectiveFrom: paidHoursSourceChange.effectiveFrom }).from(paidHoursSourceChange)
      .where(and(eq(paidHoursSourceChange.businessId, businessId), eq(paidHoursSourceChange.locationId, place.id), gt(paidHoursSourceChange.effectiveFrom, today)))
      .orderBy(asc(paidHoursSourceChange.effectiveFrom)).limit(1);
    return { locationId: place.id, name: place.name, source: await paidHoursSource(tx, businessId, place.id, today), pending: pending ? { ...pending, source: pending.source as PaidHoursSource } : null };
  }));
}

/** Only the owner chooses the source; each location changes after the windows running there today. */
export async function getOwnerPaidHoursSource(request: OwnerRequest) {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => ({ locations: await readPaidHoursLocations(tx, access.businessId) }));
}

export async function setOwnerPaidHoursSource(request: OwnerRequest, input: unknown): Promise<{ locations: LocationPaidHoursSource[] } | { error: OwnerAccessError | 'invalid_request' }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const value = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).paidHoursSource : undefined;
  if (value !== 'schedule' && value !== 'clock-ins') return { error: 'invalid_request' as const };
  return withTenantContext(access.businessId, async (tx) => {
    // Same order as payroll export/close. NO KEY UPDATE allows correction inserts'
    // FK KEY SHARE while a correction holds the location row for share.
    const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, access.businessId)).for('no key update');
    if (!tenant) return { error: 'not_found' as const };
    await tx.execute(sql`select id from public.location where business_id = ${access.businessId} order by id for no key update`);
    // Today in the tenant's zone, which is every location's local date.
    const today = localParts(new Date(), tenant.timeZone).date;
    const places = await readPaidHoursLocations(tx, access.businessId);
    // The choice is stored per location; with none there is nothing to apply it to.
    if (places.length === 0) return { error: 'not_found' as const };
    for (const place of places) {
      // Re-selecting the current source cancels a pending switch; a repeated
      // choice keeps its date.
      const effectiveFrom = value === place.source ? null
        : place.pending?.effectiveFrom ?? await nextPaidHoursDate(tx, access.businessId, place.locationId, today);
      await tx.delete(paidHoursSourceChange).where(and(eq(paidHoursSourceChange.businessId, access.businessId), eq(paidHoursSourceChange.locationId, place.locationId), gt(paidHoursSourceChange.effectiveFrom, today)));
      if (effectiveFrom) await tx.insert(paidHoursSourceChange).values({ businessId: access.businessId, locationId: place.locationId, effectiveFrom, source: value });
    }
    return { locations: await readPaidHoursLocations(tx, access.businessId) };
  });
}

// Break rule (ADR 0059): the planned unpaid break a new shift takes,
// `minutes` on a shift longer than `afterMinutes`. Only the owner sets it; it
// applies to shifts planned afterwards, never to one already planned.

export type BreakRule = { minutes: number; afterMinutes: number };

const breakRuleInput = z.object({
  minutes: z.number().int().min(0).max(240),
  afterMinutes: z.number().int().min(0).max(1440),
}).strict().refine((rule) => rule.minutes === 0 || rule.minutes < rule.afterMinutes);

export async function getOwnerBreakRule(request: OwnerRequest): Promise<{ breakRule: BreakRule } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  const [row] = await withTenantContext(access.businessId, (tx) =>
    tx.select({ minutes: business.defaultBreakMinutes, afterMinutes: business.breakAfterMinutes }).from(business).where(eq(business.id, access.businessId)));
  return row ? { breakRule: row } : { error: 'not_found' };
}

export async function setOwnerBreakRule(request: OwnerRequest, input: unknown): Promise<{ breakRule: BreakRule } | { error: OwnerAccessError | 'invalid_request' }> {
  const access = await ownerAccess(request);
  if ('error' in access) return { error: access.error };
  const parsed = breakRuleInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { minutes, afterMinutes } = parsed.data;
  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.update(business).set({ defaultBreakMinutes: minutes, breakAfterMinutes: afterMinutes, updatedAt: new Date() })
      .where(eq(business.id, access.businessId)).returning({ id: business.id });
    return row ? { breakRule: { minutes, afterMinutes } } : { error: 'not_found' as const };
  });
}
