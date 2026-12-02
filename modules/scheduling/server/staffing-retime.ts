import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { location, schedulePeriod } from '../../../db/schema/index';
import { isOverlapViolation, type Tx } from '../../../db/tx';
import { uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import type { OwnerAccessError, OwnerRequest, TenantStaffAccess } from '@/modules/scheduling/server/access';
import { minutes, timeValue } from './staffing';
import { fittingBreak } from './shift-break';
import { recordShiftChanges, shiftStates } from './shift-changes';

/**
 * Moving unpublished shifts to a staffing window's new times (owner direction
 * 2026-10-11, ADR 0047). A staffing edit still never writes a shift
 * by itself: the owner is offered this list and confirms it.
 *
 * Scope: draft periods at this location (first versions and the parallel
 * drafts the calendar prepares for published dates), this role, a business-
 * local date on one of the weekdays, local times exactly the old window, and a
 * start still to come. A published, superseded, idle or generating period is
 * never written; published dates without a draft are only counted, because
 * they change through a draft and publish (§3.1).
 *
 * Manual overrides are included and keep their flag. In the calendar flows
 * almost every planned shift is one — an assignment (`claimShift`), an added
 * position and a hand retime all set it — so leaving them out would leave the
 * owner's own 07:00 shifts behind, which is the reported problem. The
 * "preserve manual overrides" rule protects hand edits from automatic
 * rebuilding; here the owner sees and confirms this exact set, and a shift at
 * the old window is by definition one nobody retimed by hand.
 */

const window = z.object({ start: timeValue, end: timeValue }).strict()
  .refine(({ start, end }) => minutes(end) > minutes(start));

export const staffingRetimeInput = z.object({
  roleId: z.string().regex(uuidPattern),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7)
    .refine((days) => new Set(days).size === days.length),
  from: window,
  to: window,
}).strict().refine(({ from, to }) => from.start !== to.start || from.end !== to.end);

type RetimeInput = z.infer<typeof staffingRetimeInput>;

export type StaffingRetimePreview = {
  /** Unpublished draft shifts that would move. */
  shifts: number;
  /** Their business-local dates, distinct and ascending. */
  dates: string[];
  /** How many of them have someone assigned, and how many distinct people that is. */
  assigned: number;
  people: number;
  /** Upcoming matching shifts on published dates with no draft: left alone, changed in Schedule. */
  published: number;
};

export type StaffingRetimeResult = {
  moved: number;
  dates: string[];
  /** Left at the old times because the person already works the new ones in the same draft. */
  skipped: { date: string; person: string }[];
  published: number;
};

type RetimeError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'calendar_busy';

type Candidate = {
  id: string; status: 'draft' | 'published'; date: string; employeeId: string | null; person: string | null; next: string;
};

/**
 * The matching upcoming shifts, with their new range. Old and new ranges are
 * built from the shift's own local date and the wall-clock times, in the
 * tenant's zone, the way `staffingSlots` builds demand — so a daylight-saving
 * date keeps its local times and the moved shift counts as the new window's
 * cover. A published row is returned only when no draft or run covers its
 * range; that draft's copy is the one that moves.
 */
async function candidates(tx: Tx, businessId: string, locationId: string, input: RetimeInput): Promise<Candidate[]> {
  const local = (time: string) => sql`((d.day + ${time}::time) at time zone b.time_zone)`;
  const { rows } = await tx.execute(sql`
    select s.id, p.status::text as status, d.day::text as date, a.employee_id, e.first_name, e.last_name,
      tstzrange(${local(input.to.start)}, ${local(input.to.end)}, '[)')::text as next
    from scheduling.shift s
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    join public.business b on b.id = s.business_id
    cross join lateral (select (lower(s.time_range) at time zone b.time_zone)::date as day) d
    left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
    left join public.employee e on e.id = a.employee_id and e.business_id = s.business_id
    where s.business_id = ${businessId} and s.location_id = ${locationId} and p.location_id = ${locationId}
      and s.role_id = ${input.roleId}
      and extract(isodow from d.day)::int = any(${sql.param(input.weekdays)}::int[])
      and s.time_range = tstzrange(${local(input.from.start)}, ${local(input.from.end)}, '[)')
      and lower(s.time_range) > now()
      and (
        (p.status = 'draft' and ${local(input.to.start)} > now())
        or (p.status = 'published' and not exists (
          select 1 from scheduling.schedule_period n
          where n.business_id = p.business_id and n.location_id = p.location_id
            and n.start_date = p.start_date and n.end_date = p.end_date
            and n.version > p.version and n.status in ('draft', 'generating')
        ))
      )
    order by lower(s.time_range), s.id
  `);
  return rows.map((row) => ({
    id: String(row.id),
    status: row.status === 'draft' ? 'draft' : 'published',
    date: String(row.date),
    employeeId: row.employee_id === null ? null : String(row.employee_id),
    // The Schedule grid names whoever holds a shift at a venue the caller manages; this names no one else.
    person: row.first_name === null ? null : personName({ firstName: String(row.first_name), lastName: String(row.last_name) }),
    next: String(row.next),
  }));
}

const distinctDates = (rows: { date: string }[]) => [...new Set(rows.map((row) => row.date))];

async function authorized(
  request: OwnerRequest, locationId: string, input: unknown,
): Promise<{ access: TenantStaffAccess; input: RetimeInput } | { error: RetimeError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };
  const parsed = staffingRetimeInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  return { access, input: parsed.data };
}

export async function previewStaffingRetime(
  request: OwnerRequest, locationId: string, body: unknown,
): Promise<{ preview: StaffingRetimePreview } | { error: RetimeError }> {
  const auth = await authorized(request, locationId, body);
  if ('error' in auth) return auth;
  const { access, input } = auth;

  return withTenantContext(access.businessId, async (tx) => {
    const [owned] = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)));
    if (!owned) return { error: 'not_found' as const };
    const rows = await candidates(tx, access.businessId, locationId, input);
    const drafts = rows.filter((row) => row.status === 'draft');
    const held = drafts.filter((row) => row.employeeId !== null);
    return {
      preview: {
        shifts: drafts.length,
        dates: distinctDates(drafts),
        assigned: held.length,
        people: new Set(held.map((row) => row.employeeId)).size,
        published: rows.length - drafts.length,
      },
    };
  });
}

/**
 * Moves the matching draft shifts. The venue and every period row at it are
 * locked first, in the order the venue review takes them (`lockedReview`), so
 * this is ordered against publish, discard, clear, the single-period draft
 * edits and a generation claim; a run already claimed defers the whole move.
 * Candidates are re-read under the lock — the preview may be stale — and each
 * move has its own savepoint: one that would overlap the holder's other shift
 * (`shift_assignment_no_overlap`, whose range copy the assignment trigger
 * keeps) is reported and the rest still move. Assignments, override flags and
 * shift ids stay; nothing is enqueued, because nothing is published.
 */
export async function applyStaffingRetime(
  request: OwnerRequest, locationId: string, body: unknown,
): Promise<{ result: StaffingRetimeResult } | { error: RetimeError }> {
  const auth = await authorized(request, locationId, body);
  if ('error' in auth) return auth;
  const { access, input } = auth;

  return withTenantContext(access.businessId, async (tx) => {
    const [owned] = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)))
      .for('no key update');
    if (!owned) return { error: 'not_found' as const };
    const periods = await tx.select({ status: schedulePeriod.status }).from(schedulePeriod)
      .where(and(eq(schedulePeriod.businessId, access.businessId), eq(schedulePeriod.locationId, locationId)))
      .orderBy(schedulePeriod.id)
      .for('update');
    if (periods.some((period) => period.status === 'generating')) return { error: 'calendar_busy' as const };

    const rows = await candidates(tx, access.businessId, locationId, input);
    const before = await shiftStates(tx, access.businessId, { shiftIds: rows.filter((row) => row.status === 'draft').map((row) => row.id) });
    const moved: Candidate[] = [];
    const skipped: StaffingRetimeResult['skipped'] = [];
    for (const row of rows.filter((candidate) => candidate.status === 'draft')) {
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint.execute(sql`
            update scheduling.shift set time_range = ${row.next}::tstzrange,
              break_minutes = ${fittingBreak(sql`break_minutes`, sql`${row.next}::tstzrange`)}
            where id = ${row.id} and business_id = ${access.businessId}
          `);
        });
        moved.push(row);
      } catch (error) {
        if (!isOverlapViolation(error)) throw error;
        skipped.push({ date: row.date, person: row.person ?? '' });
      }
    }
    // Each moved shift records its retime.
    const after = await shiftStates(tx, access.businessId, { shiftIds: moved.map((row) => row.id) });
    await recordShiftChanges(tx, access.businessId, access.userId, after.flatMap((shift) => {
      const old = before.find((row) => row.id === shift.id);
      return old ? [{ before: old, after: shift }] : [];
    }));
    return {
      result: {
        moved: moved.length,
        dates: distinctDates(moved),
        skipped,
        published: rows.length - rows.filter((row) => row.status === 'draft').length,
      },
    };
  });
}
