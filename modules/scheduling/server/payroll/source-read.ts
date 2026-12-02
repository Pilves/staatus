import { and, eq, sql } from 'drizzle-orm';
import { paidHoursSourceChange } from '@/db/schema';
import type { Tx } from '@/db/tx';
import type { PaidHoursSource } from '@/lib/owner/paid-hours-source';
import { accountingDates } from '@/lib/people/accounting-period';

/** A published, current schedule period as payroll reads it: its end date and the location's cadence. */
export type PublishedWindow = { endDate: string; weeks: number | null };
export type SourceChange = { effectiveFrom: string; source: PaidHoursSource };
/** A window's payroll record with a frozen source map: that location's entry in it. */
export type FrozenWindow = { from: string; to: string; source: PaidHoursSource };

const addDay = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

const covering = (windows: PublishedWindow[], date: string) => windows
  .map((w) => accountingDates(w.endDate, w.weeks)).filter((w) => w.from <= date && date <= w.to);

/** Payroll's rule: the latest change on or before the date; none means schedule. */
const sourceOn = (changes: SourceChange[], date: string): PaidHoursSource =>
  changes.filter((c) => c.effectiveFrom <= date).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1)?.source ?? 'schedule';

/**
 * First local date a paid-hours source change may take effect (ADR 0051). Payroll
 * resolves a window's source by its start date, so a change dated after every
 * window running today reprices none of them: the day after the latest-ending
 * one, or tomorrow when none is running. Pure, so the rule is pinned in a unit test.
 */
export function paidHoursEffectiveDate(windows: PublishedWindow[], today: string): string {
  // A window's `to` is its period's end date, whatever the cadence.
  return addDay(covering(windows, today).map((w) => w.to).sort().at(-1) ?? today);
}

/**
 * Phone clocks run at a location on a date when the source in effect that day
 * is clock-ins, or when a published window covering it is paid from clock-ins:
 * its frozen payroll map, else the source at its start, as payroll prices it
 * (ADR 0051). A switch to schedule so keeps phones on until the last such
 * window ends; a switch to clock-ins turns them on from its date.
 */
export function phoneClockOpen(windows: PublishedWindow[], frozen: FrozenWindow[], changes: SourceChange[], date: string): boolean {
  return sourceOn(changes, date) === 'clock-ins' || covering(windows, date).some((w) =>
    (frozen.find((f) => f.from === w.from && f.to === w.to)?.source ?? sourceOn(changes, w.from)) === 'clock-ins');
}

/** The location's published, current windows, read the way payroll reads them. */
async function publishedWindows(tx: Tx, businessId: string, locationId: string): Promise<PublishedWindow[]> {
  const { rows } = await tx.execute<{ end_date: string; weeks: number | null }>(sql`
    select p.end_date::text as end_date, l.accounting_period_weeks as weeks
    from scheduling.schedule_period p
    join public.location l on l.id = p.location_id and l.business_id = p.business_id
    where p.business_id = ${businessId} and p.location_id = ${locationId} and p.status = 'published'
      and not exists (select 1 from scheduling.schedule_period n where n.business_id = p.business_id and n.previous_version_id = p.id and n.status = 'published')
  `);
  return rows.map((row) => ({ endDate: row.end_date, weeks: row.weeks }));
}

export async function nextPaidHoursDate(tx: Tx, businessId: string, locationId: string, today: string): Promise<string> {
  return paidHoursEffectiveDate(await publishedWindows(tx, businessId, locationId), today);
}

/** Three reads for the location: its windows, its frozen payroll maps and its source history. */
export async function phoneClockOpenAt(tx: Tx, businessId: string, locationId: string, date: string): Promise<boolean> {
  const windows = await publishedWindows(tx, businessId, locationId);
  const { rows: frozen } = await tx.execute<{ period_from: string; period_to: string; source: string | null }>(sql`
    select period_from::text as period_from, period_to::text as period_to, paid_hours_sources ->> (${locationId})::text as source
    from scheduling.payroll_period
    where business_id = ${businessId} and location_id = ${locationId} and paid_hours_sources is not null
  `);
  const changes = await tx.select({ effectiveFrom: paidHoursSourceChange.effectiveFrom, source: paidHoursSourceChange.source }).from(paidHoursSourceChange)
    .where(and(eq(paidHoursSourceChange.businessId, businessId), eq(paidHoursSourceChange.locationId, locationId)));
  // A map without this location prices it from schedule, as payroll does.
  return phoneClockOpen(
    windows,
    frozen.map((row) => ({ from: row.period_from, to: row.period_to, source: row.source === 'clock-ins' ? 'clock-ins' : 'schedule' })),
    changes.map((row) => ({ effectiveFrom: row.effectiveFrom, source: row.source === 'clock-ins' ? 'clock-ins' : 'schedule' })),
    date,
  );
}
