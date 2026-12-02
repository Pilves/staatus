import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { business, employee, weekdayPreference } from '@/db/schema';
import { employeeAccess, type OwnerRequest } from './access';
import { localDates, localParts } from '../rules/zoned';

const input = z.object({ choices: z.array(z.object({ weekday: z.number().int().min(1).max(7), choice: z.enum(['want', 'cannot']) }).strict()).max(7) }).strict().refine(v => new Set(v.choices.map(c => c.weekday)).size === v.choices.length);

export async function readMyWeekdays(request: OwnerRequest) {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async tx => ({ choices: await tx.select({ weekday: weekdayPreference.weekday, choice: weekdayPreference.choice }).from(weekdayPreference).where(and(eq(weekdayPreference.businessId, access.businessId), eq(weekdayPreference.employeeId, access.employeeId))).orderBy(weekdayPreference.weekday) }));
}

export async function saveMyWeekdays(request: OwnerRequest, body: unknown) {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' as const };
  return withTenantContext(access.businessId, async tx => {
    const [person] = await tx.select({ id: employee.id }).from(employee).where(and(eq(employee.businessId, access.businessId), eq(employee.id, access.employeeId), isNull(employee.erasedAt))).for('update');
    if (!person) return { error: 'not_found' as const };
    const previous = await tx.select().from(weekdayPreference).where(and(eq(weekdayPreference.businessId, access.businessId), eq(weekdayPreference.employeeId, access.employeeId)));
    const added = parsed.data.choices.filter(c => c.choice === 'cannot' && !previous.some(p => p.weekday === c.weekday && p.choice === 'cannot')).map(c => c.weekday);
    await tx.delete(weekdayPreference).where(and(eq(weekdayPreference.businessId, access.businessId), eq(weekdayPreference.employeeId, access.employeeId)));
    if (parsed.data.choices.length) await tx.insert(weekdayPreference).values(parsed.data.choices.map(c => ({ ...c, businessId: access.businessId, employeeId: access.employeeId })));
    const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, access.businessId));
    const rows = added.length ? await tx.execute(sql`
      select lower(s.time_range) as starts_at, upper(s.time_range) as ends_at, l.name as location, r.name as role
      from scheduling.shift_assignment a join scheduling.shift s on s.id=a.shift_id and s.business_id=a.business_id
      join scheduling.schedule_period p on p.id=s.period_id and p.business_id=s.business_id
      join public.location l on l.id=s.location_id and l.business_id=s.business_id
      join public.role r on r.id=s.role_id and r.business_id=s.business_id
      where a.business_id=${access.businessId} and a.employee_id=${access.employeeId} and p.status='published' and upper(s.time_range)>now()
      and not exists (select 1 from scheduling.schedule_period n where n.previous_version_id=p.id and n.business_id=p.business_id and n.status='published')
      order by lower(s.time_range)` ) : { rows: [] };
    const shifts = rows.rows.filter(row => localDates(new Date(String(row.starts_at)), new Date(String(row.ends_at)), tenant.timeZone).some(date => added.includes(localParts(new Date(`${date}T12:00:00Z`), 'UTC').weekday))).map(row => ({ startsAt: new Date(String(row.starts_at)).toISOString(), location: String(row.location), role: String(row.role) }));
    return { choices: parsed.data.choices, shifts, timeZone: tenant.timeZone };
  });
}
