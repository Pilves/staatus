import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { isOverlapViolation, type Tx } from '../../../db/tx';
import { AccountingWindowTooShortError, loadSnapshot, readAvailability, workedStatement } from './generator/load';
import { isHardAvailable } from '../rules/availability';
import { HOUR_MS, overlaps, type Interval } from '../rules/interval';
import { getJurisdictionRules, isKnownJurisdiction, UnknownJurisdictionError } from '../rules/jurisdiction';
import { isMinorAt, minorRulesAllow } from '../rules/minor';
import { employeeAccess } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import {
  approvalWarnings, decideInTx, eligibleForShift, hasUndecidedRequest, liveShift, lockShift, takesShift, tenantTimeZone,
  type SwapApproval, type SwapDecision, type SwapError,
} from './swaps';
import { filledInNextDraft, nextVersionsOf } from './cover-claims';
import { releaseDeadClaims } from './generator/run';
import { nextDraftCopies, retimedCopiesChecks } from './swap-decide';

// Open-shift claims (the project documentation §3.8
// "Open shift claims"). A shift with no assignment is open (§3.2); claiming one
// writes the same `shift_swap_request` a swap uses, and `swaps.decideSwap` is
// what turns it into an assignment.

export type OpenShift = {
  id: string;
  /** ISO 8601 instants; the caller formats them in `timeZone`. */
  startsAt: string;
  endsAt: string;
  locationName: string;
  roleName: string;
  /** The caller has claimed it and a manager has not decided yet. */
  claimed: boolean;
};

class ClaimRefused extends Error {
  constructor(readonly reason: SwapError) { super(reason); }
}

const claimInput = z.object({ shiftId: z.string().regex(uuidPattern) }).strict();

// A shift is on offer until it starts; `s` is the target shift. `clock_timestamp`,
// not `now`: `now` stays at the start of the transaction, and a claim can wait
// on its locks past the shift's start, so it must read this after them.
const hasStarted = sql`lower(s.time_range) <= clock_timestamp()`;

// Used by both the offer list and the claim transaction; `s` is the target shift.
const overlapsPublishedWork = (employeeId: string) => sql`exists (
  select 1
  from scheduling.shift_assignment a
  join scheduling.shift mine on mine.id = a.shift_id and mine.business_id = a.business_id
  join scheduling.schedule_period mp on mp.id = mine.period_id and mp.business_id = mine.business_id
  where a.employee_id = ${employeeId}
    and a.business_id = s.business_id
    and mp.status = 'published'
    and not exists (
      select 1 from scheduling.schedule_period n
      where n.previous_version_id = mp.id and n.business_id = mp.business_id
        and n.status = 'published'
    )
    and mine.time_range && s.time_range
)`;

/**
 * The open shifts this employee can take: unassigned, in the current published
 * schedule, not yet started, and at one of their own locations in one of their
 * own roles (§3.8 "Filtered to own location and role"). Also left out: one a
 * colleague has already claimed, which would read as the caller's own "waiting
 * for approval", and one `claimOpenShift` would refuse (`refusedClaims`), also
 * on the retimed next-draft copy the claim would be carried to
 * (`refusedRetimedCopies`).
 *
 * This is a preview. The claim checks again under its locks, so a race between
 * the two ends in a refusal, never a wrong assignment. A shift the claim would
 * assign with a warning to the managers stays listed (ADR 0064). So does one
 * the caller claimed and is still waiting on, and one refused only because its
 * rules check cannot be made: only the claim answers `claim_check_unavailable`.
 */
export async function listOpenShifts(
  request: OwnerRequest,
): Promise<{ shifts: OpenShift[]; timeZone: string } | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    // A next version left `generating` by a run that died would hide its
    // published open shifts until a manager next opened the Schedule.
    await releaseDeadClaims(tx, access.businessId);
    const timeZone = await tenantTimeZone(tx, access.businessId);
    const { rows } = await tx.execute(sql`
      select
        s.id,
        s.period_id,
        s.break_minutes,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        l.name as location_name,
        ro.name as role_name,
        exists (
          select 1 from scheduling.shift_swap_request r
          where r.shift_id = s.id and r.business_id = s.business_id
            and r.status in ('pending', 'accepted')
            and r.requested_by_employee_id = ${access.employeeId}
        ) as claimed
      from scheduling.shift s
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role ro on ro.id = s.role_id and ro.business_id = s.business_id
      where s.business_id = ${access.businessId}
        and ${liveShift}
        and not ${hasStarted}
        and not exists (
          select 1 from scheduling.shift_assignment a
          where a.shift_id = s.id and a.business_id = s.business_id
        )
        and ${takesShift(access.employeeId)}
        and not exists (
          select 1 from scheduling.shift_swap_request r
          where r.shift_id = s.id and r.business_id = s.business_id
            and r.status in ('pending', 'accepted')
            and r.requested_by_employee_id <> ${access.employeeId}
        )
        and not ${overlapsPublishedWork(access.employeeId)}
        -- Filled in the next draft; decideInTx refuses a claim on it.
        and not ${filledInNextDraft}
      order by lower(s.time_range), s.id
    `);

    // The caller's own undecided claim is not asked about: it is theirs to wait
    // on, and a second claim would answer `swap_exists` before any of the rules.
    const claimable = rows.filter((row) => row.claimed !== true).map((row): ListedShift => ({
      id: String(row.id),
      periodId: String(row.period_id),
      interval: { start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000), breakMinutes: Number(row.break_minutes) },
    }));
    const refused = claimable.length === 0
      ? new Set<string>()
      : await refusedClaims(tx, access.businessId, access.employeeId, timeZone, claimable);
    for (const id of await refusedRetimedCopies(tx, access.businessId, access.employeeId, claimable.filter((shift) => !refused.has(shift.id)))) {
      refused.add(id);
    }

    return {
      timeZone,
      shifts: rows.filter((row) => !refused.has(String(row.id))).map((row): OpenShift => ({
        id: String(row.id),
        startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
        endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
        locationName: String(row.location_name),
        roleName: String(row.role_name),
        claimed: row.claimed === true,
      })),
    };
  });
}

type ListedShift = { id: string; periodId: string; interval: Interval };

const WEEK_MS = 7 * 24 * HOUR_MS;

/**
 * Which of these shifts a claim by this person would refuse, on the rules in
 * `refusedWarnings` the list's own query does not answer: hard availability,
 * an overlap with anything `Snapshot.worked` holds, and a minor's limits. The
 * same rule functions over the same rows as the claim, so the two agree. An
 * adult's hours and rest rules only warn, so they are not asked.
 *
 * One person's reads over the listed range, never `loadSnapshot` per period:
 * the calendar plans one period per day and the employee pages run this on
 * every render. The statement count does not grow with shifts or periods.
 */
async function refusedClaims(
  tx: Tx,
  businessId: string,
  employeeId: string,
  timeZone: string,
  shifts: ListedShift[],
): Promise<Set<string>> {
  // A week each side of a period's own listed shifts, as `loadSnapshot` widens
  // its range: availability reads the days beside a shift, and a minor's caps and
  // rest reach a week around it.
  const windows = new Map<string, { start: number; end: number }>();
  for (const { periodId, interval } of shifts) {
    const seen = windows.get(periodId);
    windows.set(periodId, {
      start: Math.min(seen?.start ?? Infinity, interval.start.getTime() - WEEK_MS),
      end: Math.max(seen?.end ?? -Infinity, interval.end.getTime() + WEEK_MS),
    });
  }
  const periods = [...windows.values()];
  const instant = (ms: number) => new Date(ms).toISOString();
  const from = instant(Math.min(...periods.map((period) => period.start)));
  const to = instant(Math.max(...periods.map((period) => period.end)));

  const { rows: [person] } = await tx.execute(sql`
    select e.is_minor, e.compulsory_education, e.date_of_birth, b.jurisdiction
    from public.employee e
    join public.business b on b.id = e.business_id
    where e.id = ${employeeId} and e.business_id = ${businessId}
  `);
  const { templatesBy, exceptionsBy } = await readAvailability(tx, businessId, timeZone, from, to, employeeId);
  const templates = templatesBy.get(employeeId) ?? [];
  const exceptions = exceptionsBy.get(employeeId) ?? [];

  // What counts as worked depends on the period: its own next draft never does.
  // So the claim's statement runs for each listed period, within this one
  // statement, over that period's window: rows then follow the work near a
  // period's shifts, not every period times everything in the listed range.
  const worked = await tx.execute(sql`
    select target.id as target_id, w.starts_at, w.ends_at, w.break_minutes
    from unnest(
      ${sql.param([...windows.keys()])}::uuid[],
      ${sql.param(periods.map((period) => instant(period.start)))}::timestamptz[],
      ${sql.param(periods.map((period) => instant(period.end)))}::timestamptz[]
    ) as target(id, load_start, load_end)
    cross join lateral (${workedStatement(businessId, sql`target.id`, sql`target.load_start`, sql`target.load_end`, employeeId)}) as w
  `);
  const workedBy = new Map<string, Interval[]>();
  for (const row of worked.rows) {
    const periodId = String(row.target_id);
    const list = workedBy.get(periodId) ?? [];
    list.push({ start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000), breakMinutes: Number(row.break_minutes) });
    workedBy.set(periodId, list);
  }

  const profile = {
    dateOfBirth: person.date_of_birth === null ? null : String(person.date_of_birth),
    compulsoryEducation: Boolean(person.compulsory_education),
  };
  // Without known rules the claim answers `claim_check_unavailable`, which the
  // list does not preview. The page must not fail on it either.
  const jurisdiction = String(person.jurisdiction);
  const rules = isKnownJurisdiction(jurisdiction) ? getJurisdictionRules(jurisdiction) : null;

  const refused = shifts.filter(({ periodId, interval }) => {
    const existing = workedBy.get(periodId) ?? [];
    return !isHardAvailable(interval, templates, exceptions, timeZone)
      || existing.some((work) => overlaps(interval, work))
      || (rules !== null
        && isMinorAt(Boolean(person.is_minor), profile.dateOfBirth, interval.start)
        && !minorRulesAllow(interval, existing, profile, rules, timeZone));
  });
  return new Set(refused.map((shift) => shift.id));
}

/**
 * Which of these shifts a claim would refuse on the retimed next-draft copy it
 * would be carried to (`retimedCopyChecks` in `decideInTx`, ADR 0068
 * amendment): the same copy lookup and checks, batched for the list. A copy
 * that only breaks an hours or rest rule stays listed (ADR 0064), as does one
 * whose check cannot be made. Same-slot copies are not checked, as the claim
 * does not check them.
 */
async function refusedRetimedCopies(tx: Tx, businessId: string, employeeId: string, shifts: ListedShift[]): Promise<string[]> {
  if (shifts.length === 0) return [];
  const copies = [...(await nextDraftCopies(tx, businessId, shifts.map((shift) => shift.id), employeeId))]
    .filter(([, copy]) => copy.retimed);
  if (copies.length === 0) return [];
  const checked = await retimedCopiesChecks(tx, businessId, employeeId, copies.map(([, copy]) => copy));
  return copies.filter(([, copy]) => {
    const result = checked.get(copy.id);
    return result !== undefined && 'error' in result && result.error !== 'claim_check_unavailable';
  }).map(([shiftId]) => shiftId);
}

/**
 * One tap to claim (§4.4 "Open shift claim"). The claim is a swap request whose
 * requester and taker are the same person, so it needs no colleague's
 * acceptance.
 *
 * Every employee’s claim (ADR 0055) is approved at once by the same decision
 * path used for approvals, also when it breaks an hours or rest rule, which
 * the managers are then told (ADR 0064). A shift that has started, an overlap,
 * a time outside the person's availability, a minor's limits and a rules check
 * that cannot be made are refused without creating a pending request.
 */
export async function claimOpenShift(
  request: OwnerRequest,
  input: unknown,
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = claimInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { shiftId } = parsed.data;

  try {
    return await withTenantContext(access.businessId, (tx) => claimInTx(tx, access.businessId, access.employeeId, shiftId));
  } catch (error) {
    // Only an automatic approval reassigns, so only it can meet the overlap
    // guard: a shift of theirs approved since the check. Nothing is kept.
    if (error instanceof ClaimRefused) return { error: error.reason };
    if (isOverlapViolation(error)) return { error: 'shift_overlap' };
    throw error;
  }
}

async function claimInTx(
  tx: Tx,
  businessId: string,
  employeeId: string,
  shiftId: string,
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  // Serialize this employee's claims and assignment writes before the shift.
  // This also waits for erasure, as required by ADR 0027.
  await tx.execute(sql`
    select id from public.employee
    where id = ${employeeId} and business_id = ${businessId}
    for update
  `);
  // A draft containing overlapping work can become published while a claim is
  // in flight. Lock its period before the target shift, matching publication's
  // period-before-shift order, then read the current published version below.
  // The shift's own next version too: the approval reads whether that draft
  // fills it and copies the claim into it, so no edit of it may run between.
  await tx.execute(sql`
    select p.id from scheduling.schedule_period p
    where p.business_id = ${businessId} and ((p.status in ('draft', 'published')
      and exists (
        select 1 from scheduling.shift_assignment a
        join scheduling.shift mine on mine.id = a.shift_id and mine.business_id = a.business_id
        join scheduling.shift target on target.id = ${shiftId} and target.business_id = mine.business_id
        where a.employee_id = ${employeeId} and a.business_id = p.business_id
          and mine.period_id = p.id and mine.time_range && target.time_range
      )) or p.id in (${nextVersionsOf(businessId, shiftId)}))
    order by p.id for share of p
  `);
  await lockShift(tx, businessId, shiftId);

  const open = await tx.execute(sql`
    select s.period_id, s.location_id, s.role_id, s.break_minutes, ${overlapsPublishedWork(employeeId)} as overlaps,
           ${hasStarted} as started,
           extract(epoch from lower(s.time_range)) as starts_at,
           extract(epoch from upper(s.time_range)) as ends_at
    from scheduling.shift s
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    where s.id = ${shiftId}
      and s.business_id = ${businessId}
      and ${liveShift}
      and not exists (
        select 1 from scheduling.shift_assignment a
        where a.shift_id = s.id and a.business_id = s.business_id
      )
  `);
  if (open.rows.length === 0) return { error: 'shift_unavailable' as SwapError };
  if (open.rows[0].started === true) return { error: 'shift_started' as SwapError };

  // The same filter `listOpenShifts` applies: a shift the employee was never
  // offered cannot be claimed by id (§3.8 "Filtered to own location and role").
  if (!await eligibleForShift(tx, businessId, employeeId, shiftId)) {
    return { error: 'not_eligible' as SwapError };
  }

  if (open.rows[0].overlaps === true) return { error: 'shift_overlap' as SwapError };

  if (await hasUndecidedRequest(tx, businessId, shiftId)) {
    return { error: 'swap_exists' as SwapError };
  }

  const shift = open.rows[0];
  const checked = await claimWarnings(tx, businessId, employeeId, {
    shiftId,
    periodId: String(shift.period_id),
    locationId: String(shift.location_id),
    roleId: String(shift.role_id),
    // Working hours, as the generator counts them (ADR 0059).
    interval: { start: new Date(Number(shift.starts_at) * 1000), end: new Date(Number(shift.ends_at) * 1000), breakMinutes: Number(shift.break_minutes) },
  });
  if ('error' in checked) return checked;

  const { rows } = await tx.execute(sql`
    insert into scheduling.shift_swap_request
      (business_id, shift_id, requested_by_employee_id, target_employee_id, status)
    values (${businessId}, ${shiftId}, ${employeeId}, ${employeeId}, 'accepted')
    returning id
  `);
  const decided = await decideInTx(tx, businessId, String(rows[0].id), true, 'automatic', checked.warnings);
  // A decision refusal must roll back the inserted request as well as any
  // partial writes: no new claim may remain in the manager queue.
  if ('error' in decided) throw new ClaimRefused(decided.error);
  return decided;
}

// Who may take the shift at all, work it would overlap, a time outside the
// person's hard availability (a day off, approved leave, a weekday they cannot
// work, an owner's window) and a minor's limits are never approved
// automatically. The adult hours and rest rules are, and the managers are told
// (ADR 0064).
const refusedWarnings: readonly SwapApproval['warnings'][number][] = ['eligibility', 'availability', 'minor', 'overlap'];

/**
 * The approver's warnings for this claim (ADR 0064), or the refusal of one
 * that cannot be approved automatically: a refused warning, or a check that
 * cannot be made.
 */
async function claimWarnings(
  tx: Tx,
  businessId: string,
  employeeId: string,
  target: { shiftId: string; periodId: string; locationId: string; roleId: string; interval: { start: Date; end: Date; breakMinutes?: number } },
): Promise<{ warnings: SwapApproval['warnings'] } | { error: 'claim_restricted' | 'claim_check_unavailable' }> {
  let snapshot;
  try {
    snapshot = await loadSnapshot(tx, businessId, target.periodId);
  } catch (error) {
    if (error instanceof AccountingWindowTooShortError || error instanceof UnknownJurisdictionError) return { error: 'claim_check_unavailable' };
    throw error;
  }
  if (!snapshot.employees.some((person) => person.id === employeeId)) return { error: 'claim_check_unavailable' };
  const warnings = approvalWarnings(snapshot, employeeId, target);
  return warnings.some((rule) => refusedWarnings.includes(rule)) ? { error: 'claim_restricted' } : { warnings };
}
