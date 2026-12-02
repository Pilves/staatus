import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { uuidPattern } from '@/lib/people/input';
import { tenantStaffAccess, inLocationScope, type OwnerRequest } from './access';
import { dayNeeds } from './calendar-demand';

export type StaffingDayChange = { date: string; roleId: string; roleName: string;
  windows: { startTime: string; endTime: string; headcount: number; weekly: number; overridden: boolean }[] };

/** Upcoming configuration, with the whole role-day snapshot needed for a safe reset. */
export async function listStaffingDayChanges(request: OwnerRequest, venue: string, page = 1): Promise<{ changes: StaffingDayChange[]; hasNext: boolean; page: number } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(venue)) return { error: 'invalid_id' };
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) return { error: 'invalid_request' };
  if (!inLocationScope(access, venue)) return { error: 'forbidden' };
  return withTenantContext(access.businessId, async tx => {
    const { rows } = await tx.execute(sql`
      with page_keys as (
        select distinct o.date as day, o.role_id
        from scheduling.staffing_day_override o join public.business b on b.id=o.business_id
        where o.business_id=${access.businessId} and o.location_id=${venue}
          and o.date >= (now() at time zone b.time_zone)::date
        order by o.date,o.role_id limit 51 offset ${(page - 1) * 50}
      ), days as (
        select distinct null::uuid as period_id, ${venue}::uuid as location_id, p.day from page_keys p
      ), ${dayNeeds(access.businessId)}
      select n.day::text as date,n.role_id,r.name as role_name,to_char(n.start_time,'HH24:MI') as start_time,
        to_char(n.end_time,'HH24:MI') as end_time,n.headcount,n.weekly,n.overridden
      from effective_needs n join public.role r on r.business_id=${access.businessId} and r.id=n.role_id
      join page_keys p on p.day=n.day and p.role_id=n.role_id
      order by n.day,n.role_id,n.start_time,n.end_time
    `);
    const groups = new Map<string, StaffingDayChange>();
    for (const r of rows) {
      const id = `${r.date}:${r.role_id}`;
      const item = groups.get(id) ?? { date: String(r.date), roleId: String(r.role_id), roleName: String(r.role_name), windows: [] };
      item.windows.push({ startTime: String(r.start_time), endTime: String(r.end_time), headcount: Number(r.headcount), weekly: Number(r.weekly), overridden: r.overridden === true });
      groups.set(id, item);
    }
    const changes = [...groups.values()];
    return { changes: changes.slice(0, 50), hasNext: changes.length > 50, page };
  });
}
