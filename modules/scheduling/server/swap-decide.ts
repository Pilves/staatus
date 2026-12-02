import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { notifySwapEvent } from './notifications/request-notify';
import { closeCoverOfClaimedShift, draftCopy, filledInNextDraft, holdNextVersions } from './cover-claims';
import { recordDecision, shiftStates, type ShiftChangeStep } from './shift-changes';
import { inLocationScope, tenantStaffAccess, type OwnerRequest, type TenantStaffAccess } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import { leftBy } from '../../../lib/people/left';
import { liveShift } from './swap-read';
import { snapshotOrNull, type SwapApproval } from './swap-rules';
import { brokenRules, existingFor } from '../rules/precheck';
import type { SwapDecision, SwapError, SwapStatus } from './swaps';
import { isOverlapViolation, type Tx } from '../../../db/tx';

// The manager's decision on a swap or claim, and the one path every approval
// takes, automatic ones included. `swaps.ts` calls `decideInTx` and re-exports it.

const decisionInput = z.object({ decision: z.enum(['approve', 'decline']) }).strict();

/**
 * The manager's decision (§3.8 "Not active until manager approval").
 *
 * Approval is a **reassignment of the existing shift**, not a new version of
 * the schedule: the shift keeps its id, its time, its location, its role and
 * its period, and only `shift_assignment.employee_id` moves. That is what the
 * schema separated the two tables for (§3.2 "a swap is a reassignment, not a
 * delete-and-recreate"), and what keeps the calendar diff and the employee's
 * own view pointing at the same shift. "Never modify a published schedule in
 * place" is about the schedule's shape — which shifts exist, when and where —
 * which no swap changes; a new shape is still a parallel draft.
 *
 * The shift is flagged as a manual override, so a later regeneration of the
 * range copies the approved swap forward instead of handing the shift back to
 * the person who gave it away.
 *
 * Everything happens in one transaction. The request is only marked decided
 * after the shift has been re-checked, and the reassignment that follows can
 * only fail by throwing — the overlap guard — which rolls the decision back
 * with it. There is no state where the request says approved and the schedule
 * disagrees.
 */
export async function decideSwap(
  request: OwnerRequest,
  swapId: string,
  input: unknown,
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(swapId)) return { error: 'invalid_id' };
  const parsed = decisionInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const approving = parsed.data.decision === 'approve';

  try {
    return await withTenantContext(access.businessId, (tx) => decideInTx(tx, access.businessId, swapId, approving, access));
  } catch (error) {
    // The whole transaction is gone, decision included: the taker keeps their
    // other shift and this one keeps its employee.
    if (isOverlapViolation(error)) return { error: 'shift_overlap' };
    throw error;
  }
}

/**
 * The decision itself, in the caller's transaction. `decider` is the manager's
 * access, or `'automatic'` when an employee's claim approves itself
 * (ADR 0055, 0064) or an open offer goes to an available colleague (ADR 0058):
 * there is then no location authority to check, nobody in
 * `decided_by_user_id`, and `auto_approved` says why. Every lock, check and
 * write below is the same for both, so an automatic approval can do nothing a
 * manager's could not.
 *
 * An overlap still surfaces as the database's exception; the caller decides
 * what it means. `warnings` are the rules an automatic claim breaks, named to
 * the managers it tells (ADR 0064).
 */
export async function decideInTx(
  tx: Tx,
  businessId: string,
  swapId: string,
  approving: boolean,
  decider: TenantStaffAccess | 'automatic',
  warnings: SwapApproval['warnings'] = [],
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  // Both parties' employee rows before the shift, the order ADR 0027 fixes
  // (employee before schedule rows). Erasure updates that row first, so an
  // approval and an erasure of either party serialise here: one that has
  // committed is seen below, one in flight is waited for, and one that
  // starts later waits for this decision and then finds it made.
  const parties = await tx.execute(sql`
    select e.id, e.user_id, e.erased_at is not null as erased,
      ${leftBy('e', sql`(select lower(s.time_range) from scheduling.shift s where s.id = r.shift_id and s.business_id = r.business_id)`)} as has_left
    from public.employee e
    join scheduling.shift_swap_request r
      on e.id in (r.requested_by_employee_id, r.target_employee_id)
      and r.business_id = e.business_id
    where r.id = ${swapId} and r.business_id = ${businessId}
    order by e.id
    for share of e
  `);
  // The shift before the read, as every writer of a request does
  // (`lockShift`): a publish carrying this request to the next version
  // holds it, and the read below then sees where the request went.
  await tx.execute(sql`
    select 1 from scheduling.shift
    where id = (select shift_id from scheduling.shift_swap_request
                where id = ${swapId} and business_id = ${businessId})
      and business_id = ${businessId}
    for update
  `);
  // A claim reads the next draft below, so it holds that draft too: a draft
  // edit running now refuses the approval rather than fill the slot twice.
  const isClaim = (await tx.execute(sql`
    select 1 from scheduling.shift_swap_request
    where id = ${swapId} and business_id = ${businessId} and requested_by_employee_id = target_employee_id
  `)).rows.length > 0;
  const draftBusy = approving && isClaim && !await holdNextVersions(tx, businessId, sql`(
    select shift_id from scheduling.shift_swap_request where id = ${swapId} and business_id = ${businessId})`);
  const found = await tx.execute(sql`
    select r.status, r.shift_id, r.target_employee_id,
           (select s.location_id from scheduling.shift s
            where s.id = r.shift_id and s.business_id = r.business_id) as location_id,
           (select 1 from scheduling.shift s
            join scheduling.schedule_period p
              on p.id = s.period_id and p.business_id = s.business_id
            where s.id = r.shift_id and s.business_id = r.business_id and ${liveShift}) as live,
           (select ${filledInNextDraft} from scheduling.shift s
            where s.id = r.shift_id and s.business_id = r.business_id) as filled
    from scheduling.shift_swap_request r
    where r.id = ${swapId} and r.business_id = ${businessId}
  `);
  if (found.rows.length === 0) return { error: 'not_found' as SwapError };
  const target = found.rows[0];
  // The shift's location decides the authority, before the status does: a
  // manager must not learn from the error whether a request next door is
  // still open (§3.6).
  if (decider !== 'automatic' && !inLocationScope(decider, String(target.location_id))) {
    return { error: 'forbidden' as SwapError };
  }
  if (decider !== 'automatic' && decider.role === 'location_manager' && parties.rows.some(row => row.user_id === decider.userId)) {
    return { error: 'forbidden' as SwapError };
  }
  if (target.status !== 'accepted') return { error: 'not_accepted' as SwapError };
  // Re-checked at the decision, not only at the request: a republish can
  // supersede the period in between, and the shift is then not the
  // schedule's any more.
  if (approving && target.live === null) return { error: 'shift_unavailable' as SwapError };
  // The next draft already fills the open shift (ADR 0068): approving a claim
  // too would put a person on it whom publishing that draft drops. A swap's
  // shift is held, so its draft copy is filled by the giver; not a refusal.
  if (approving && isClaim && (draftBusy || target.filled === true)) return { error: 'shift_unavailable' as SwapError };
  if (approving) {
    // Named only while the request was still an open offer: its taker was
    // not locked above, and a manager cannot have seen it accepted yet.
    const locked = new Set(parties.rows.map((row) => String(row.id)));
    if (!locked.has(String(target.target_employee_id))) return { error: 'not_accepted' as SwapError };
    // Erasure closes the requests of the person it erases; this refuses one
    // that raced it, so an approval never puts `[deleted]` on a shift.
    if (parties.rows.some((row) => row.erased === true)) return { error: 'erased' as SwapError };
    // A taker who has left by the shift's start is offered nothing (ADR 0061),
    // read under the same lock a departure takes before it writes the date.
    if (parties.rows.some((row) => String(row.id) === String(target.target_employee_id) && row.has_left === true)) {
      return { error: 'not_eligible' as SwapError };
    }
  }

  // Where the approval reaches the next draft, read before anything is
  // written: a refusal of a claim's retimed copy must leave nothing behind,
  // and a manager's refusal commits.
  let reported = warnings;
  const copy = approving ? await nextDraftCopy(tx, businessId, String(target.shift_id), String(target.target_employee_id)) : null;
  if (isClaim && copy !== null && copy.retimed) {
    const checked = await retimedCopyChecks(tx, businessId, String(target.target_employee_id), copy);
    if ('error' in checked) return checked;
    reported = [...new Set([...warnings, ...checked.warnings])];
  }

  // The status predicate is the lock, as it is for publish: two managers
  // deciding the same request produce one decision.
  const decided = await tx.execute(sql`
    update scheduling.shift_swap_request
    set status = ${approving ? 'approved' : 'declined'},
        decided_by_user_id = ${decider === 'automatic' ? null : decider.userId},
        auto_approved = ${decider === 'automatic'},
        decided_at = now()
    where id = ${swapId} and business_id = ${businessId} and status = 'accepted'
    returning id, status
  `);
  if (decided.rows.length === 0) return { error: 'not_accepted' as SwapError };

  if (approving) {
    const shiftId = String(target.shift_id);
    const takerId = String(target.target_employee_id);
    // The shift as it stood, holder included, for its change record.
    const [before] = await shiftStates(tx, businessId, { shiftIds: [shiftId] });
    const giverId = before.employeeId;
    // One statement for both shapes: a swap replaces the assignment, a
    // claim on an open shift creates the first one.
    await tx.execute(sql`
      insert into scheduling.shift_assignment (business_id, shift_id, employee_id)
      values (${businessId}, ${shiftId}, ${takerId})
      on conflict (shift_id) do update
        set employee_id = excluded.employee_id, assigned_at = now()
    `);
    // The next run must not hand the shift back (§3.2 "Manual override").
    await tx.execute(sql`
      update scheduling.shift set is_manual_override = true
      where id = ${shiftId} and business_id = ${businessId}
    `);
    // An approved claim fills a gap the last run reported (ADR 0010).
    await tx.execute(sql`
      delete from scheduling.unfilled_shift
      where shift_id = ${shiftId} and business_id = ${businessId}
    `);
    // A claim filled an open shift: nobody else can be asked to cover it.
    if (giverId === null) {
      await closeCoverOfClaimedShift(tx, businessId, shiftId, takerId, decider === 'automatic' ? null : decider.userId);
    }
    const inDraft = copy === null ? null : await approveInNextDraft(tx, businessId, copy.id, takerId);
    await recordDecision(tx, businessId, decider === 'automatic' ? 'automatic' : decider.userId, [
      { before, after: { ...before, employeeId: takerId } },
      ...(inDraft ? [inDraft] : []),
    ]);
  }

  // §3.7 "Swap request approved or declined → both employees". The actor is
  // the manager, who is no party to the request, so nobody is filtered out.
  // An automatic approval also tells the managers who would have decided.
  await notifySwapEvent(
    tx,
    businessId,
    swapId,
    approving ? 'swap_approved' : 'swap_declined',
    null,
    reported,
  );

  return {
    swap: { id: String(decided.rows[0].id), status: decided.rows[0].status as SwapStatus },
  };
}

export type DraftCopy = {
  id: string;
  periodId: string;
  locationId: string;
  roleId: string;
  interval: { start: Date; end: Date; breakMinutes: number };
  /** Not the published shift's slot (location, role, exact times): the draft moved it. */
  retimed: boolean;
  takerHasLeft: boolean;
};

/**
 * An approved swap reaches the next version too, while that version is still a
 * draft (§3.1 "Next version"): the draft is a copy of the published schedule,
 * and publishing it would otherwise quietly hand the shift back to the person
 * who gave it away.
 *
 * The draft copy of the shift (`draftCopy`: the same slot, or the same
 * lineage however the draft retimed it, preferred) that still has the giver
 * (still open, for a claim), or null. A copy the manager gave someone else
 * is their decision, and a claim on it is refused before this
 * (`filledInNextDraft`). A copy the taker overlaps in the draft is skipped,
 * which the database would refuse; the approval itself must not fail on a
 * draft nobody has published, and publishing closes a claim or swap this
 * could not follow, with a notice (`closeDroppedApprovals`). A claim carried
 * to a retimed copy is checked there first (`retimedCopyChecks`).
 */
async function nextDraftCopy(tx: Tx, businessId: string, shiftId: string, takerId: string): Promise<DraftCopy | null> {
  return (await nextDraftCopies(tx, businessId, [shiftId], takerId)).get(shiftId) ?? null;
}

/** `nextDraftCopy` for several shifts in one statement, by published shift id. */
export async function nextDraftCopies(
  tx: Tx, businessId: string, shiftIds: string[], takerId: string,
): Promise<Map<string, DraftCopy>> {
  const { rows } = await tx.execute(sql`
    select target.id as shift_id, c.* from unnest(${sql.param(shiftIds)}::uuid[]) as target(id)
    cross join lateral (
    select d.id, d.period_id, d.location_id, d.role_id, d.break_minutes,
      extract(epoch from lower(d.time_range)) as starts_at,
      extract(epoch from upper(d.time_range)) as ends_at,
      not (d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range) as retimed,
      exists (
        select 1 from public.employee e
        where e.id = ${takerId} and e.business_id = d.business_id and ${leftBy('e', sql`lower(d.time_range)`)}
      ) as taker_has_left
    from scheduling.shift s
    join scheduling.schedule_period n
      on n.previous_version_id = s.period_id and n.business_id = s.business_id and n.status = 'draft'
    join scheduling.shift d on d.period_id = n.id and ${draftCopy}
    left join scheduling.shift_assignment da on da.shift_id = d.id and da.business_id = d.business_id
    where s.id = target.id and s.business_id = ${businessId}
      and da.employee_id is not distinct from (
        select a.employee_id from scheduling.shift_assignment a where a.shift_id = s.id and a.business_id = s.business_id)
      and not exists (
        select 1 from scheduling.shift_assignment o
        where o.period_id = n.id and o.business_id = n.business_id
          and o.employee_id = ${takerId} and o.time_range && d.time_range
      )
    order by d.lineage_id = s.lineage_id desc, d.id
    limit 1
    ) as c
  `);
  return new Map(rows.map((row): [string, DraftCopy] => [String(row.shift_id), {
    id: String(row.id),
    periodId: String(row.period_id),
    locationId: String(row.location_id),
    roleId: String(row.role_id),
    interval: { start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000), breakMinutes: Number(row.break_minutes) },
    retimed: row.retimed === true,
    takerHasLeft: row.taker_has_left === true,
  }]));
}

/**
 * A claim's checks (`claimOpenShift`) on the retimed draft copy it would be
 * carried to (ADR 0068 amendment): the copy's times, location and role, and
 * the claimant's work in that draft and around it, as a draft edit reads it
 * (`warningsFor` in `draft.ts`). Refused with the claim's own reasons: left by
 * its start or outside the location or role (`not_eligible`), hard
 * availability or a minor's limits (`claim_restricted`), rules that cannot
 * be built (`claim_check_unavailable`). The hours and rest rules a claim may
 * break (ADR 0064) are returned, for the managers to be told. An overlap
 * never reaches here (`nextDraftCopy`). Runs under the decision's locks: the
 * claimant's employee row, the shift and its next versions.
 */
async function retimedCopyChecks(
  tx: Tx, businessId: string, takerId: string, copy: DraftCopy,
): Promise<{ warnings: SwapApproval['warnings'] } | { error: SwapError }> {
  return (await retimedCopiesChecks(tx, businessId, takerId, [copy])).get(copy.id)!;
}

type CopyCheck = { warnings: SwapApproval['warnings'] } | { error: SwapError };

/**
 * `retimedCopyChecks` for several copies, by copy id: one snapshot per draft
 * period and one read of the claimant's work in all of them. Takes no locks;
 * the open-shift list previews with it (`listOpenShifts`).
 */
export async function retimedCopiesChecks(
  tx: Tx, businessId: string, takerId: string, copies: DraftCopy[],
): Promise<Map<string, CopyCheck>> {
  const results = new Map<string, CopyCheck>();
  const pending = copies.filter((copy) => {
    if (copy.takerHasLeft) results.set(copy.id, { error: 'not_eligible' });
    return !copy.takerHasLeft;
  });
  if (pending.length === 0) return results;
  const periodIds = [...new Set(pending.map((copy) => copy.periodId))];
  const snapshots = new Map<string, Awaited<ReturnType<typeof snapshotOrNull>>>();
  for (const periodId of periodIds) snapshots.set(periodId, await snapshotOrNull(tx, businessId, periodId));
  const { rows } = await tx.execute(sql`
    select s.id, s.period_id, s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at
    from scheduling.shift s
    join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
    where s.business_id = ${businessId} and s.period_id = any(${sql.param(periodIds)}::uuid[])
      and a.employee_id = ${takerId}
  `);
  for (const copy of pending) {
    const snapshot = snapshots.get(copy.periodId);
    const person = snapshot?.employees.find((e) => e.id === takerId);
    if (!snapshot || !person) {
      results.set(copy.id, { error: 'claim_check_unavailable' });
      continue;
    }
    const assigned = rows.filter((row) => String(row.period_id) === copy.periodId && String(row.id) !== copy.id).map((row) => ({
      employeeId: takerId,
      shiftId: String(row.id),
      start: new Date(Number(row.starts_at) * 1000),
      end: new Date(Number(row.ends_at) * 1000),
      breakMinutes: Number(row.break_minutes),
    }));
    const broken = brokenRules(person, copy, existingFor(snapshot.worked, assigned, takerId, copy.id), snapshot);
    if (broken.includes('eligibility')) results.set(copy.id, { error: 'not_eligible' });
    else if (broken.includes('availability') || broken.includes('minor')) results.set(copy.id, { error: 'claim_restricted' });
    else results.set(copy.id, { warnings: broken });
  }
  return results;
}

/**
 * Puts the taker on the next draft's copy (`nextDraftCopy`). Returns the draft
 * shift's change, for its record.
 */
async function approveInNextDraft(
  tx: Tx,
  businessId: string,
  draftShiftId: string,
  takerId: string,
): Promise<ShiftChangeStep> {
  const [before] = await shiftStates(tx, businessId, { shiftIds: [draftShiftId] });
  await tx.execute(sql`
    insert into scheduling.shift_assignment (business_id, shift_id, employee_id)
    values (${businessId}, ${draftShiftId}, ${takerId})
    on conflict (shift_id) do update set employee_id = excluded.employee_id, assigned_at = now()
  `);
  await tx.execute(sql`
    update scheduling.shift set is_manual_override = true
    where id = ${draftShiftId} and business_id = ${businessId}
  `);
  await tx.execute(sql`
    delete from scheduling.unfilled_shift
    where shift_id = ${draftShiftId} and business_id = ${businessId}
  `);
  return { before, after: { ...before, employeeId: takerId } };
}
