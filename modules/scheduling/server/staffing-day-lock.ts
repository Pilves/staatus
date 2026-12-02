import { sql } from 'drizzle-orm';
import type { Tx } from '@/db/tx';

/** Call after the period row is locked and confirmed non-generating. */
export async function lockStaffingDayPeriod(tx: Tx, businessId: string, periodId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('staffing-day:' || ${businessId}::text || ':' || ${periodId}::text, 0))`);
}

/** Configuration and demand materialization share this tenant-venue lock. */
export async function lockStaffingLocation(tx: Tx, businessId: string, locationId: string) {
  // NO KEY UPDATE still serializes venue writers but permits the KEY SHARE
  // acquired by existing period-first shift inserts through their location FK.
  const { rows } = await tx.execute(sql`select id from public.location where business_id=${businessId} and id=${locationId} for no key update`);
  return rows.length > 0;
}

/** Fingerprint the complete recurring role-day, including windows currently masked by overrides. */
export async function weeklyDayFingerprint(tx: Tx, businessId: string, locationId: string, roleId: string, date: string) {
  const { rows } = await tx.execute(sql`select to_char(start_time,'HH24:MI') as start_time,
      to_char(end_time,'HH24:MI') as end_time,sum(headcount)::int as headcount
    from scheduling.staffing_target where business_id=${businessId} and location_id=${locationId} and role_id=${roleId}
      and weekday=extract(isodow from ${date}::date)::int
      and (effective_from is null or effective_from <= ${date}::date) and (effective_to is null or effective_to >= ${date}::date)
    group by start_time,end_time order by start_time,end_time`);
  return JSON.stringify(rows.map(r => [String(r.start_time), String(r.end_time), Number(r.headcount)]));
}
