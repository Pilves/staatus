import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { inLocationScope, tenantStaffAccess, type OwnerRequest } from './access';
import { scheduleDates } from './calendar-view';
import { releaseDeadClaims } from './generator/run';

/**
 * A fingerprint of what the owner Schedule shows for one venue and view,
 * so an open page can tell cheaply that someone else changed it.
 *
 * It hashes the rows `getCalendar` draws from instead of counting writes: every
 * path that changes the view (calendar edits and undo, publish and discard,
 * generation, swap and claim decisions, open-offer assignment, availability and
 * leave, staffing, day notes, people and roles) moves it without having to
 * remember to, and a read never does. The scope is the calendar's: the venue's
 * drafts, the versions overlapping the dates in view, and the venue's people.
 */
export async function calendarRevision(
  request: OwnerRequest,
  venue: string,
  date: string,
  view: string,
): Promise<{ revision: string } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(venue)) return { error: 'invalid_id' };
  if (!isoDateValue.safeParse(date).success) return { error: 'invalid_request' };
  if (!inLocationScope(access, venue)) return { error: 'forbidden' };
  const { from, to } = scheduleDates(date, view);
  const b = access.businessId;
  const { rows } = await withTenantContext(b, async (tx) => {
    // An open page asks every 20 s, so a crashed run's dates come back without a reload.
    await releaseDeadClaims(tx, b);
    return tx.execute(sql`
    with periods as (
      select p.id, p.status, p.version, p.start_date, p.end_date from scheduling.schedule_period p
      where p.business_id = ${b} and p.location_id = ${venue} and p.status <> 'superseded'
        and (p.status = 'draft' or (p.start_date <= ${to} and p.end_date >= ${from}))
    ), people as (
      select employee_id from public.employee_location where business_id = ${b} and location_id = ${venue}
    ), lines as (
      select 'period ' || p::text as line from periods p
      union all
      -- The holder only: a reminder stamp on the assignment is not something the grid shows.
      select 'shift ' || s::text || ' ' || coalesce(a.employee_id::text, 'open') || ' ' || coalesce(u::text, '')
      from scheduling.shift s
      join periods p on p.id = s.period_id
      left join scheduling.shift_assignment a on a.business_id = s.business_id and a.shift_id = s.id
      left join scheduling.unfilled_shift u on u.business_id = s.business_id and u.shift_id = s.id
      where s.business_id = ${b}
      union all
      select 'request ' || r::text from scheduling.shift_swap_request r
      join scheduling.shift s on s.business_id = r.business_id and s.id = r.shift_id
      where r.business_id = ${b} and s.location_id = ${venue} and r.status in ('pending', 'accepted')
      union all
      select 'target ' || t::text from scheduling.staffing_target t where t.business_id = ${b} and t.location_id = ${venue}
      union all
      select 'day_need ' || o::text from scheduling.staffing_day_override o
      where o.business_id = ${b} and o.location_id = ${venue} and o.date between ${from} and ${to}
      union all
      select 'note ' || n::text from scheduling.calendar_day_note n
      where n.business_id = ${b} and n.location_id = ${venue} and n.date between ${from} and ${to}
      union all
      -- What the rows and tiles show of a person and a role: name, colour, roles, leaving and erasure.
      select 'person ' || concat_ws(' ', e.id, e.first_name, e.last_name, e.color, e.left_on, e.erased_at)
      from public.employee e join people p on p.employee_id = e.id where e.business_id = ${b}
      union all
      select 'holds ' || concat_ws(' ', er.employee_id, er.role_id) from public.employee_role er join people using (employee_id)
      where er.business_id = ${b}
      union all
      select 'role ' || concat_ws(' ', r.id, r.name) from public.role r where r.business_id = ${b}
      union all
      select 'weekly ' || w::text from scheduling.availability_template w join people using (employee_id) where w.business_id = ${b}
      union all
      select 'day ' || x::text from scheduling.availability_exception x join people using (employee_id)
      where x.business_id = ${b} and x.exception_date between ${from}::date - 1 and ${to}::date + 1
      union all
      select 'weekday ' || d::text from scheduling.weekday_preference d join people using (employee_id) where d.business_id = ${b}
      union all
      -- What the grid and the requests panel show of a pending request: never its type or note.
      select 'leave ' || concat_ws(' ', l.id, l.start_date, l.end_date, l.start_time, l.end_time)
      from scheduling.leave_request l join people using (employee_id)
      where l.business_id = ${b} and l.status = 'pending'
    )
    select exists (select 1 from public.location where business_id = ${b} and id = ${venue}) as found,
      md5(coalesce((select string_agg(line, ' | ' order by line) from lines), '')) as revision
  `);
  });
  return rows[0]?.found ? { revision: String(rows[0].revision) } : { error: 'not_found' };
}
