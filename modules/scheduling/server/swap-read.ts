import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { employeeAccess, locationScopeSql, tenantStaffAccess, type OwnerRequest } from '@/modules/scheduling/server/access';
import { loadSnapshot } from './generator/load';
import type { Snapshot } from './generator/types';
import { approvalWarnings, offerCandidate, offerShifts, snapshotOrNull, whoCanTake, type SwapApproval } from './swap-rules';
import type { SwapError, SwapStatus, SwapView } from './swaps';
import { leftBy } from '../../../lib/people/left';
import { personName } from '../../../lib/people/person-name';
import type { Tx } from '../../../db/tx';

// The read side of swaps: what the employee's swap screen and the manager's
// queue show. No locks and no writes; those are in `swaps.ts`.

/**
 * The shifts an employee may still act on: the current published version of a
 * period, ending in the future. Same visibility rule as `listMyShifts` — a
 * draft is the owner's working copy and a superseded version is a schedule
 * nobody works any more.
 */
export const liveShift = sql`
  p.status = 'published'
  and upper(s.time_range) > now()
  and not exists (
    select 1 from scheduling.schedule_period n
    where n.previous_version_id = p.id
      and n.business_id = p.business_id
      and n.status = 'published'
  )`;

/** The joined facts of `SwapView`; the filters differ, the columns never do. */
const viewColumns = sql`
  r.id,
  r.status,
  r.shift_id,
  r.note,
  r.requested_by_employee_id = r.target_employee_id as is_claim,
  extract(epoch from lower(s.time_range)) as starts_at,
  extract(epoch from upper(s.time_range)) as ends_at,
  l.name as location_name,
  ro.name as role_name,
  req.first_name as from_first_name, req.last_name as from_last_name,
  tgt.first_name as to_first_name, tgt.last_name as to_last_name`;

const viewJoins = sql`
  from scheduling.shift_swap_request r
  join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
  join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
  join public.location l on l.id = s.location_id and l.business_id = s.business_id
  join public.role ro on ro.id = s.role_id and ro.business_id = s.business_id
  join public.employee req
    on req.id = r.requested_by_employee_id and req.business_id = r.business_id
  left join public.employee tgt
    on tgt.id = r.target_employee_id and tgt.business_id = r.business_id`;

const toView = (row: Record<string, unknown>): SwapView => ({
  id: String(row.id),
  status: row.status as SwapStatus,
  shiftId: String(row.shift_id),
  kind: row.is_claim === true ? 'claim' : 'swap',
  startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
  endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
  locationName: String(row.location_name),
  roleName: String(row.role_name),
  fromName: personName({ firstName: String(row.from_first_name), lastName: String(row.from_last_name) }),
  toName: row.to_first_name === null ? null : personName({ firstName: String(row.to_first_name), lastName: String(row.to_last_name) }),
  note: row.note === null ? null : String(row.note),
});

/**
 * The tenant's own zone (`business.time_zone`, ADR 0033), as `listMyShifts`
 * reads it — there is no per-employee zone. Refuses rather than guesses when
 * the business is missing: a default zone would put every instant an hour off.
 */
export async function tenantTimeZone(tx: Tx, businessId: string): Promise<string> {
  const { rows } = await tx.execute(sql`
    select time_zone from public.business where id = ${businessId}
  `);
  if (!rows[0]) throw new Error(`No business ${businessId} to read a time zone from`);
  return String(rows[0].time_zone);
}

/** A shift the caller could still offer, and a colleague who could take it (`listOfferTakers`). */
export type OfferableShift = {
  id: string;
  startsAt: string;
  endsAt: string;
  locationName: string;
  roleName: string;
};

export type Colleague = { id: string; name: string };

export type MySwaps = {
  outgoing: SwapView[];
  incoming: SwapView[];
  /** Own shifts with no undecided request — everything the offer form may name. */
  shifts: OfferableShift[];
  timeZone: string;
};

/**
 * Everything the employee's swap screen shows (§4.4 "Shift swap workflow"):
 * what they offered, what waits for their answer — a request naming them, or
 * an open offer they are eligible for — and the shifts an offer can be made
 * of. Who each can go to is `listOfferTakers`, read only where the form is.
 */
export async function listMySwaps(
  request: OwnerRequest,
): Promise<MySwaps | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select ${viewColumns}, r.requested_by_employee_id = ${access.employeeId} as outgoing
      ${viewJoins}
      where r.business_id = ${access.businessId}
        and ${liveShift}
        and (
          r.requested_by_employee_id = ${access.employeeId}
          or (
            r.status = 'pending'
            and r.requested_by_employee_id <> ${access.employeeId}
            and (
              r.target_employee_id = ${access.employeeId}
              or (
                r.target_employee_id is null
                and not exists (
                  select 1 from public.employee e
                  where e.id = ${access.employeeId} and e.business_id = r.business_id
                    and ${leftBy('e', sql`lower(s.time_range)`)}
                )
                and exists (
                  select 1 from public.employee_location el
                  where el.employee_id = ${access.employeeId}
                    and el.location_id = s.location_id
                    and el.business_id = r.business_id
                )
                and exists (
                  select 1 from public.employee_role er
                  where er.employee_id = ${access.employeeId}
                    and er.role_id = s.role_id
                    and er.business_id = r.business_id
                )
              )
            )
          )
        )
      order by lower(s.time_range), r.id
    `);

    const mine = await tx.execute(sql`
      select
        s.id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        l.name as location_name,
        ro.name as role_name
      from scheduling.shift_assignment a
      join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role ro on ro.id = s.role_id and ro.business_id = s.business_id
      where a.business_id = ${access.businessId}
        and a.employee_id = ${access.employeeId}
        and ${liveShift}
        and not exists (
          select 1 from scheduling.shift_swap_request r
          where r.shift_id = s.id and r.business_id = s.business_id
            and r.status in ('pending', 'accepted')
        )
      order by lower(s.time_range), s.id
    `);

    return {
      timeZone: await tenantTimeZone(tx, access.businessId),
      outgoing: rows.filter((row) => row.outgoing === true).map(toView),
      incoming: rows.filter((row) => row.outgoing !== true).map(toView),
      shifts: mine.rows.map((row): OfferableShift => ({
        id: String(row.id),
        startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
        endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
        locationName: String(row.location_name),
        roleName: String(row.role_name),
      })),
    };
  });
}

/**
 * Who each of the caller's shifts can be offered to by name (§3.8):
 * of the colleagues the shift could go to (`offerCandidate`), only those who
 * can take it (`whoCanTake`), in its order. Only the shifts `listMySwaps`
 * lists as theirs to offer are answered; any other id is left out. A shift
 * whose period's rules cannot be built lists nobody, as a named offer of it
 * would be refused. Only names leave here: why a colleague is left out is
 * never said. No locks: the offer itself checks again.
 */
export async function listOfferTakers(
  request: OwnerRequest,
  shiftIds: string[],
): Promise<{ takers: Record<string, Colleague[]> } | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const own = await tx.execute(sql`
      select s.id
      from scheduling.shift s
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      where s.id = any(${sql.param(shiftIds)}::uuid[])
        and s.business_id = ${access.businessId}
        and a.employee_id = ${access.employeeId}
        and ${liveShift}
        and not exists (
          select 1 from scheduling.shift_swap_request r
          where r.shift_id = s.id and r.business_id = s.business_id
            and r.status in ('pending', 'accepted')
        )
    `);
    const ownIds = own.rows.map((row) => String(row.id));
    const shifts = await offerShifts(tx, access.businessId, ownIds);
    const { rows } = await tx.execute(sql`
      select o.shift_id, e.id, e.first_name, e.last_name
      from unnest(${sql.param(ownIds)}::uuid[]) as o(shift_id)
      join public.employee e
        on e.business_id = ${access.businessId}
        and e.id <> ${access.employeeId}
        and ${offerCandidate(access.employeeId, sql`o.shift_id`)}
    `);
    const snapshots = new Map<string, Snapshot | null>();
    const takers: Record<string, Colleague[]> = {};
    for (const shift of shifts) {
      if (!snapshots.has(shift.periodId)) {
        snapshots.set(shift.periodId, await snapshotOrNull(tx, access.businessId, shift.periodId));
      }
      const snapshot = snapshots.get(shift.periodId);
      const pool = rows
        .filter((row) => String(row.shift_id) === shift.shiftId)
        .map((row) => ({ id: String(row.id), firstName: String(row.first_name), lastName: String(row.last_name) }));
      takers[shift.shiftId] = snapshot
        ? whoCanTake(snapshot, shift, pool).map((person) => ({ id: person.id, name: personName(person) }))
        : [];
    }
    return { takers };
  });
}

/**
 * The manager's queue (§3.9 "Pending requests"): only requests a colleague has
 * already accepted, each with every rule the taker would break. An owner sees
 * the tenant's; a location manager sees the shifts at the locations they hold
 * (§3.6), which is the same narrowing the schedule grid uses.
 *
 * One snapshot per period, not per request — the generator's loader is a
 * dozen or so queries and a queue is usually several requests against the same
 * schedule.
 */
export async function listSwapApprovals(
  request: OwnerRequest,
): Promise<{ requests: SwapApproval[]; timeZone: string } | { error: SwapError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select ${viewColumns}, s.period_id, s.location_id, s.role_id, s.break_minutes, r.target_employee_id,
        (${access.role === 'owner'} or (req.user_id is distinct from ${access.userId} and tgt.user_id is distinct from ${access.userId})) as can_decide
      ${viewJoins}
      where r.business_id = ${access.businessId}
        and r.status = 'accepted'
        and ${locationScopeSql(access, sql`s.location_id`)}
        and ${liveShift}
      order by lower(s.time_range), r.id
    `);

    const snapshots = new Map<string, Snapshot>();
    const requests: SwapApproval[] = [];
    for (const row of rows) {
      const periodId = String(row.period_id);
      let snapshot = snapshots.get(periodId);
      if (!snapshot) {
        snapshot = await loadSnapshot(tx, access.businessId, periodId);
        snapshots.set(periodId, snapshot);
      }
      const view = toView(row);
      const warnings = approvalWarnings(snapshot, String(row.target_employee_id), {
        shiftId: view.shiftId,
        locationId: String(row.location_id),
        roleId: String(row.role_id),
        interval: { start: new Date(view.startsAt), end: new Date(view.endsAt), breakMinutes: Number(row.break_minutes) },
      });
      requests.push({ ...view, warnings, canDecide: row.can_decide === true });
    }
    return { requests, timeZone: await tenantTimeZone(tx, access.businessId) };
  });
}
