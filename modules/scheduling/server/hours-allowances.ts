import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { uuidPattern } from '@/lib/people/input';
import { personName } from '@/lib/people/person-name';
import { inLocationScope, readableEmployee, tenantStaffAccess, type OwnerRequest, type OwnerAccessError } from './access';

const input = z.object({
  employeeId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  hours: z.number().positive().max(744).multipleOf(0.25).nullable(),
  reason: z.string().trim().min(1).max(500),
}).strict();
type Error = OwnerAccessError | 'invalid_id' | 'invalid_request';
export type HoursAllowanceView = {
  months: string[];
  people: { id: string; name: string }[];
  allowances: { employeeId: string; month: string; hours: number; reason: string; approvedAt: string }[];
};

/** Employee-wide approvals are visible only for people at this period's venue. */
export async function getHoursAllowances(request: OwnerRequest, periodId: string): Promise<{ view: HoursAllowanceView } | { error: Error }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`select location_id, start_date, end_date from scheduling.schedule_period
      where business_id = ${access.businessId} and id = ${periodId}`);
    const period = rows[0];
    if (!period) return { error: 'not_found' as const };
    if (!inLocationScope(access, String(period.location_id))) return { error: 'forbidden' as const };
    const months: string[] = [];
    const cursor = new Date(`${String(period.start_date).slice(0, 7)}-01T00:00:00Z`);
    const last = String(period.end_date).slice(0, 7);
    while (cursor.toISOString().slice(0, 7) <= last) {
      months.push(cursor.toISOString().slice(0, 7));
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    const people = await tx.execute(sql`select e.id, e.first_name, e.last_name from public.employee e
      join public.employee_location el on el.employee_id = e.id and el.business_id = e.business_id
      where e.business_id = ${access.businessId} and e.erased_at is null and el.location_id = ${period.location_id}
      order by e.last_name, e.first_name, e.id`);
    const ids = people.rows.map((p) => String(p.id));
    const allowances = ids.length === 0 ? [] : (await tx.execute(sql`
      select employee_id, month::text, max_hours, reason, approved_at from scheduling.employee_hours_allowance
      where business_id = ${access.businessId} and employee_id = any(${sql.param(ids)}::uuid[])
        and revoked_at is null and month >= ${months[0] + '-01'}::date and month <= ${last + '-01'}::date
      order by month, employee_id
    `)).rows;
    return { view: {
      months,
      people: people.rows.map((p) => ({ id: String(p.id), name: personName({ firstName: String(p.first_name), lastName: String(p.last_name) }) })),
      allowances: allowances.map((a) => ({ employeeId: String(a.employee_id), month: String(a.month).slice(0, 7), hours: Number(a.max_hours), reason: String(a.reason), approvedAt: new Date(String(a.approved_at)).toISOString() })),
    } };
  });
}

/** Serialize with the generator's candidate-pool share lock; retain replaced/revoked decisions. */
export async function saveHoursAllowance(request: OwnerRequest, periodId: string, body: unknown): Promise<{ saved: true } | { error: Error }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const data = parsed.data;
  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`select location_id, start_date, end_date from scheduling.schedule_period
      where business_id = ${access.businessId} and id = ${periodId}`);
    const period = rows[0];
    if (!period) return { error: 'not_found' as const };
    if (!inLocationScope(access, String(period.location_id))) return { error: 'forbidden' as const };
    if (data.month < String(period.start_date).slice(0, 7) || data.month > String(period.end_date).slice(0, 7)) return { error: 'invalid_request' as const };
    const personAccess = await readableEmployee(tx, access, data.employeeId);
    if (personAccess !== 'ok') return { error: personAccess };
    const link = await tx.execute(sql`select 1 from public.employee_location where business_id = ${access.businessId}
      and employee_id = ${data.employeeId} and location_id = ${period.location_id}`);
    if (link.rows.length === 0) return { error: 'forbidden' as const };
    const month = data.month + '-01';
    await tx.execute(sql`update scheduling.employee_hours_allowance set revoked_at = now(), revoked_by_user_id = ${access.userId}
      where business_id = ${access.businessId} and employee_id = ${data.employeeId} and month = ${month}::date and revoked_at is null`);
    if (data.hours !== null) await tx.execute(sql`insert into scheduling.employee_hours_allowance
      (business_id, employee_id, month, max_hours, reason, approved_by_user_id)
      values (${access.businessId}, ${data.employeeId}, ${month}::date, ${data.hours}, ${data.reason}, ${access.userId})`);
    return { saved: true as const };
  });
}
