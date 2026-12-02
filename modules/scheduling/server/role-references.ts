import { sql } from 'drizzle-orm';
import type { Tx } from '@/db/tx';
import { countRoleRateReferences } from './payroll/role-reference';

/** Counts retained scheduling references while People holds the role lock. */
export async function staffingRoleReferences(tx: Tx, businessId: string, roleId: string) {
  const { rows } = await tx.execute(sql`
    select (select count(*) from scheduling.staffing_target where business_id = ${businessId} and role_id = ${roleId})
      + (select count(*) from scheduling.staffing_day_override o join public.business b on b.id = o.business_id
        where o.business_id = ${businessId} and o.role_id = ${roleId}
          and o.date >= (now() at time zone b.time_zone)::date) as targets,
      (select count(*) from scheduling.staffing_day_override o join public.business b on b.id = o.business_id
        where o.business_id = ${businessId} and o.role_id = ${roleId}
          and o.date < (now() at time zone b.time_zone)::date) as overrides,
      (select count(*) from scheduling.shift where business_id = ${businessId} and role_id = ${roleId}) as shifts
  `);
  return { targets: Number(rows[0].targets), overrides: Number(rows[0].overrides),
    shifts: Number(rows[0].shifts), rates: await countRoleRateReferences(tx, businessId, roleId) };
}
