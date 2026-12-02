import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { notifySwapEvent } from './notifications/request-notify';
import { employeeAccess, type EmployeeAccessError } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import { leftBy } from '../../../lib/people/left';
import type { OwnerRequest } from '@/modules/scheduling/server/access';
import {
  availableTaker, offerCandidate, offerShifts, snapshotOrNull, whoCanTake,
  type PoolMember,
} from './swap-rules';
import { decideInTx } from './swap-decide';
import { liveShift } from './swap-read';
import { isOverlapViolation, type Tx } from '../../../db/tx';
import { droppedApproval, holdsCopy } from './cover-claims';

// Who may take a shift lives in `swap-rules.ts`; what callers imported from here is re-exported.
export { approvalWarnings, type SwapApproval } from './swap-rules';

// The manager's decision lives in `swap-decide.ts`; likewise re-exported.
export { decideInTx, decideSwap } from './swap-decide';

// The read side lives in `swap-read.ts`; likewise re-exported.
export {
  listMySwaps, listOfferTakers, listSwapApprovals, liveShift, tenantTimeZone,
  type Colleague, type MySwaps, type OfferableShift,
} from './swap-read';

// Shift swaps and the manager decision on them
// (the project documentation §3.8,
// the project documentation §4.4). Open-shift claims are the same record
// with no counterparty; `open-shifts.ts` writes those and every one of them is
// decided here.

export type SwapStatus = 'pending' | 'accepted' | 'approved' | 'declined' | 'cancelled';

/**
 * - `shift_not_mine` — the shift is not the caller's to give away.
 * - `shift_unavailable` — it is not in the current published schedule any more,
 *   or it is in the past, or (an open shift) the next draft already fills it
 *   (`filledInNextDraft`). Re-checked at approval: a period can be superseded
 *   between the request and the decision.
 * - `shift_started` — an open shift that has started can no longer be claimed
 *   (`open-shifts.ts`).
 * - `swap_exists` — the shift already has an undecided request. One at a time,
 *   or two approvals would fight over the same assignment.
 * - `not_eligible` — the employee does not work that location or hold that
 *   role, so the shift was never theirs to be offered (§3.8).
 * - `not_pending` / `not_accepted` — somebody already answered.
 * - `shift_overlap` — the taker already works an overlapping shift in that
 *   period. The one hard stop, and it is the database's, not this module's.
 * - `erased` — a party to the request has been erased (§2.5). Erasure closes
 *   their requests; this is the refusal for one that raced it.
 * - `colleague_unavailable` — the colleague a named offer names cannot take
 *   the shift (`whoCanTake`). Never says why.
 * - `swap_restricted` — the colleague a pending offer names can no longer take
 *   it, so they cannot accept it.
 */
export type SwapError =
  | EmployeeAccessError
  | 'invalid_request'
  | 'invalid_id'
  | 'unknown_employee'
  | 'shift_not_mine'
  | 'shift_unavailable'
  | 'shift_started'
  | 'swap_exists'
  | 'not_eligible'
  | 'not_pending'
  | 'not_accepted'
  | 'shift_overlap'
  | 'claim_restricted'
  | 'claim_check_unavailable'
  | 'colleague_unavailable'
  | 'swap_restricted'
  | 'erased';

/** What both surfaces show. `toName` is null while an open offer waits for a taker. */
export type SwapView = {
  id: string;
  status: SwapStatus;
  shiftId: string;
  /** A claim has no counterparty: the requester is the taker (§3.2 "Open shifts"). */
  kind: 'swap' | 'claim';
  /** ISO 8601 instants; the caller formats them in `timeZone`. */
  startsAt: string;
  endsAt: string;
  locationName: string;
  roleName: string;
  fromName: string;
  toName: string | null;
  note: string | null;
};

export type SwapDecision = { id: string; status: SwapStatus };

const uuidValue = z.string().regex(uuidPattern);

const proposeInput = z.object({
  shiftId: uuidValue,
  /** Null offers the shift to any eligible colleague (§3.8 "Shift swap"). */
  targetEmployeeId: uuidValue.nullable().default(null),
  note: z.string().max(500).nullable().default(null),
}).strict();

const responseInput = z.object({ decision: z.enum(['accept', 'decline']) }).strict();

/**
 * Serialises the writers of one shift's requests. `hasUndecidedRequest` and
 * the insert that follows it are a read-then-write with nothing between them:
 * two employees claiming the same open shift in the same moment would both
 * pass the check and both land an `accepted` row, and the manager would
 * approve two requests for one shift. Taking the shift row first makes the
 * second caller wait until the first has committed its request and then see
 * it. Every writer of `shift_swap_request` must take it before it reads.
 */
export async function lockShift(tx: Tx, businessId: string, shiftId: string): Promise<void> {
  await tx.execute(sql`
    select 1 from scheduling.shift
    where id = ${shiftId} and business_id = ${businessId}
    for update
  `);
}

/**
 * The shift aliased `s` is one this employee could be offered: the location and
 * role filter of §3.8, for someone who has not left by its start (ADR 0061).
 * One predicate, so `eligibleForShift` and the open-shift list cannot disagree.
 */
export const takesShift = (employeeId: string) => sql`exists (
        select 1 from public.employee_location el
        where el.employee_id = ${employeeId}
          and el.location_id = s.location_id
          and el.business_id = s.business_id
      )
      and exists (
        select 1 from public.employee_role er
        where er.employee_id = ${employeeId}
          and er.role_id = s.role_id
          and er.business_id = s.business_id
      )
      -- Nobody is offered a shift from the day they leave (ADR 0061).
      and not exists (
        select 1 from public.employee e
        where e.id = ${employeeId} and e.business_id = s.business_id
          and ${leftBy('e', sql`lower(s.time_range)`)}
      )`;

/**
 * Whether this shift is one that employee could be offered at all: the
 * location and role filter of §3.8 "Filtered to own location and role", for
 * someone who has not left by its start (ADR 0061).
 * `listOpenShifts` and `listMySwaps` apply it when they choose what to show;
 * the writers apply it so a shift that was never shown cannot be claimed or
 * handed over by id. Whether the person may actually work this particular
 * shift stays the approver's call, told in warnings (§3.1 step 3).
 */
export async function eligibleForShift(
  tx: Tx,
  businessId: string,
  employeeId: string,
  shiftId: string,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from scheduling.shift s
    where s.id = ${shiftId}
      and s.business_id = ${businessId}
      and ${takesShift(employeeId)}
  `);
  return rows.length > 0;
}

/** True when the shift already has an undecided request (§3.2 partial completion). */
export async function hasUndecidedRequest(
  tx: Tx,
  businessId: string,
  shiftId: string,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    select 1 from scheduling.shift_swap_request
    where shift_id = ${shiftId} and business_id = ${businessId}
      and status in ('pending', 'accepted')
  `);
  return rows.length > 0;
}

/**
 * Offers one of the caller's own shifts — to a named colleague, or to anyone
 * eligible when `targetEmployeeId` is null (§3.8 "Shift swap").
 *
 * A named request is a proposal until the colleague accepts it and a manager
 * approves it, and only to a colleague who can take the shift: the test the
 * offer form lists them by (`whoCanTake`), so a stale or crafted
 * request cannot name someone it leaves out. An offer to anyone goes at once
 * to the best available colleague when there is one (ADR 0058), and otherwise
 * waits for a claim as before.
 */
export async function proposeSwap(
  request: OwnerRequest,
  input: unknown,
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = proposeInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { shiftId, targetEmployeeId, note } = parsed.data;
  if (targetEmployeeId === access.employeeId) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    // People before the shift (ADR 0027): an open offer may be decided in
    // this transaction, and the decision locks both parties; a named one
    // reads its colleague's rules, which their next assignment would change.
    const pool = await lockOfferPool(tx, access.businessId, access.employeeId, shiftId, targetEmployeeId);
    await lockShift(tx, access.businessId, shiftId);

    const mine = await tx.execute(sql`
      select s.id
      from scheduling.shift s
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      where s.id = ${shiftId}
        and s.business_id = ${access.businessId}
        and a.employee_id = ${access.employeeId}
        and ${liveShift}
    `);
    if (mine.rows.length === 0) return { error: 'shift_not_mine' as SwapError };

    if (targetEmployeeId !== null) {
      const { rows } = await tx.execute(sql`
        select 1 from public.employee
        where id = ${targetEmployeeId} and business_id = ${access.businessId}
      `);
      if (rows.length === 0) return { error: 'unknown_employee' as SwapError };
      if (!await eligibleForShift(tx, access.businessId, targetEmployeeId, shiftId)) {
        return { error: 'not_eligible' as SwapError };
      }
    }

    if (await hasUndecidedRequest(tx, access.businessId, shiftId)) {
      return { error: 'swap_exists' as SwapError };
    }

    if (targetEmployeeId !== null) {
      const takes = await canTakeByName(tx, access.businessId, shiftId, pool);
      if (takes === null) return { error: 'claim_check_unavailable' as SwapError };
      if (!takes) return { error: 'colleague_unavailable' as SwapError };
    }

    const { rows } = await tx.execute(sql`
      insert into scheduling.shift_swap_request
        (business_id, shift_id, requested_by_employee_id, target_employee_id, note, status)
      values (${access.businessId}, ${shiftId}, ${access.employeeId}, ${targetEmployeeId},
              ${note}, 'pending')
      returning id, status
    `);
    const swapId = String(rows[0].id);
    if (targetEmployeeId === null) {
      const given = await giveToAvailable(tx, access.businessId, swapId, shiftId, pool);
      if (given) return { swap: given };
    }
    // Same transaction as the request, so an offer nobody was told about never
    // exists. Throwing is the only way out (a returned error would commit).
    await notifySwapEvent(
      tx,
      access.businessId,
      swapId,
      targetEmployeeId === null ? 'swap_open_posted' : 'swap_requested',
      access.employeeId,
    );
    return { swap: { id: swapId, status: rows[0].status as SwapStatus } };
  });
}

/**
 * Locks the offerer and every colleague who could take their open offer
 * (ADR 0058), and returns the colleagues (`offerCandidate`). `only` narrows
 * them to the one colleague a named offer names, so a named offer
 * or its acceptance locks its two parties and nobody else. One
 * statement in id order, as the generator takes its pool, so the two cannot
 * deadlock.
 *
 * `no key update`: it waits for, and holds off, every writer that reads a
 * person's rules before putting them on a shift — a claim, an assignment or an
 * erasure (`update`), a decision or a generation run (`share`). The hours and
 * rest the choice reads next cannot then be overtaken by a second assignment of
 * the same person. An erasure or a departure that committed while this waited
 * is re-read here, and its row is left out.
 */
async function lockOfferPool(
  tx: Tx,
  businessId: string,
  offererId: string,
  shiftId: string,
  only: string | null = null,
): Promise<PoolMember[]> {
  const { rows } = await tx.execute(sql`
    select e.id, e.first_name, e.last_name
    from public.employee e
    where e.business_id = ${businessId}
      and (
        e.id = ${offererId}
        or (${only === null ? sql`true` : sql`e.id = ${only}`} and ${offerCandidate(offererId, shiftId)})
      )
    order by e.id
    for no key update
  `);
  return rows
    .filter((row) => String(row.id) !== offererId)
    .map((row) => ({ id: String(row.id), firstName: String(row.first_name), lastName: String(row.last_name) }));
}

/**
 * Whether the colleague a named offer locked (`lockOfferPool` with `only`) can
 * take the shift (`whoCanTake`); false when the pool left them out,
 * null when the period's rules cannot be built.
 */
async function canTakeByName(tx: Tx, businessId: string, shiftId: string, pool: PoolMember[]): Promise<boolean | null> {
  if (pool.length === 0) return false;
  const [shift] = await offerShifts(tx, businessId, [shiftId]);
  const snapshot = await snapshotOrNull(tx, businessId, shift.periodId);
  return snapshot === null ? null : whoCanTake(snapshot, shift, pool).length > 0;
}

class NotGiven extends Error {}

/**
 * Gives a just-written open offer to the best available colleague, as an
 * automatic claim's approval does (ADR 0055): the request names them and
 * `decideInTx(…, 'automatic')` decides it, with every lock, check, write and
 * notification of that path. Null when nobody qualifies, or when the decision
 * refuses or meets the overlap guard: the savepoint then leaves the open offer
 * exactly as written, for claims as before. A period whose snapshot cannot be
 * built is a check that was not made, so nobody is chosen.
 */
async function giveToAvailable(
  tx: Tx,
  businessId: string,
  swapId: string,
  shiftId: string,
  pool: PoolMember[],
): Promise<SwapDecision | null> {
  if (pool.length === 0) return null;
  const [shift] = await offerShifts(tx, businessId, [shiftId]);
  const snapshot = await snapshotOrNull(tx, businessId, shift.periodId);
  if (snapshot === null) return null;
  const takerId = availableTaker(snapshot, shift, pool);
  if (takerId === null) return null;

  try {
    return await tx.transaction(async (savepoint) => {
      await savepoint.execute(sql`
        update scheduling.shift_swap_request
        set target_employee_id = ${takerId}, status = 'accepted'
        where id = ${swapId} and business_id = ${businessId}
      `);
      const decided = await decideInTx(savepoint, businessId, swapId, true, 'automatic');
      if ('error' in decided) throw new NotGiven(decided.error);
      return decided.swap;
    });
  } catch (error) {
    if (error instanceof NotGiven || isOverlapViolation(error)) return null;
    throw error;
  }
}

/**
 * The colleague's half of the decision (§4.4 "accept/decline actions").
 *
 * Accepting an open offer is how the taker is named, so the status predicate is
 * the lock: two colleagues racing for the same offer produce one acceptance and
 * one `not_pending`. Still nothing moves on the schedule — the manager decides.
 *
 * Accepting an offer made to them by name holds the colleague to the test the
 * offer was made under (`namedAcceptRefusal`). An open offer's
 * acceptance is not held to it: its warnings are the approver's to read
 * (§3.1 step 3).
 */
export async function respondToSwap(
  request: OwnerRequest,
  swapId: string,
  input: unknown,
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(swapId)) return { error: 'invalid_id' };
  const parsed = responseInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const accepting = parsed.data.decision === 'accept';

  return withTenantContext(access.businessId, async (tx) => {
    if (accepting) {
      const refusal = await namedAcceptRefusal(tx, access.businessId, swapId, access.employeeId);
      if (refusal) return { error: refusal };
    }
    // An offer with no taker can be accepted by anyone it was not made by; a
    // named request can only be answered by the colleague it names.
    const mine = accepting
      ? sql`(r.target_employee_id = ${access.employeeId} or r.target_employee_id is null)`
      : sql`r.target_employee_id = ${access.employeeId}`;
    const { rows } = await tx.execute(sql`
      update scheduling.shift_swap_request r
      set status = ${accepting ? 'accepted' : 'declined'},
          target_employee_id = coalesce(r.target_employee_id, ${access.employeeId})
      where r.id = ${swapId}
        and r.business_id = ${access.businessId}
        and r.status = 'pending'
        and r.requested_by_employee_id <> ${access.employeeId}
        and ${mine}
      returning r.id, r.status
    `);
    if (rows.length > 0) {
      // Accepting moves the request into the manager's queue and declining
      // ends it; §3.7 tells the requester either way.
      await notifySwapEvent(
        tx,
        access.businessId,
        swapId,
        accepting ? 'swap_accepted' : 'swap_declined',
        access.employeeId,
      );
      return { swap: { id: String(rows[0].id), status: rows[0].status as SwapStatus } };
    }

    const existing = await tx.execute(sql`
      select status from scheduling.shift_swap_request
      where id = ${swapId} and business_id = ${access.businessId}
    `);
    if (existing.rows.length === 0) return { error: 'not_found' as SwapError };
    return { error: (existing.rows[0].status === 'pending' ? 'forbidden' : 'not_pending') as SwapError };
  });
}

/**
 * Why the colleague a pending offer names may not accept it, or null:
 * the offer can be older than a shift, leave or hours they have taken on since.
 * Locked as the named offer was, both parties before the shift. Null as well
 * for a request that is not such an offer to them; the acceptance's own
 * predicate answers that.
 */
async function namedAcceptRefusal(
  tx: Tx,
  businessId: string,
  swapId: string,
  employeeId: string,
): Promise<SwapError | null> {
  const { rows } = await tx.execute(sql`
    select shift_id, requested_by_employee_id
    from scheduling.shift_swap_request
    where id = ${swapId} and business_id = ${businessId}
      and status = 'pending'
      and target_employee_id = ${employeeId}
      and requested_by_employee_id <> ${employeeId}
  `);
  if (rows.length === 0) return null;
  const shiftId = String(rows[0].shift_id);
  const pool = await lockOfferPool(tx, businessId, String(rows[0].requested_by_employee_id), shiftId, employeeId);
  await lockShift(tx, businessId, shiftId);
  // A publish that held the shift may have moved the request to the next
  // version's (`carryOverRequests`); that one is checked, under its own lock.
  const moved = await tx.execute(sql`
    select 1 from scheduling.shift_swap_request
    where id = ${swapId} and business_id = ${businessId} and shift_id <> ${shiftId}
  `);
  if (moved.rows.length > 0) return namedAcceptRefusal(tx, businessId, swapId, employeeId);
  if (pool.length === 0) return 'not_eligible';
  const takes = await canTakeByName(tx, businessId, shiftId, pool);
  return takes === null ? 'claim_check_unavailable' : takes ? null : 'swap_restricted';
}

/**
 * The requester takes their own undecided request back (§3.8): a named offer a
 * colleague has not answered, an open offer nobody has taken, or a claim still
 * waiting for the manager.
 *
 * `cancelled` is a tombstone, not a delete: the request stays readable on the
 * employee's own list, and because `hasUndecidedRequest` counts only `pending`
 * and `accepted` the shift is immediately offerable again. Nothing on the
 * schedule moves — an undecided request never moved anything.
 *
 * The status predicate is the lock, as it is for the other two writers: a
 * withdrawal racing a manager's approval loses, and answers `not_pending`.
 */
export async function withdrawSwap(
  request: OwnerRequest,
  swapId: string,
): Promise<{ swap: SwapDecision } | { error: SwapError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(swapId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      update scheduling.shift_swap_request r
      set status = 'cancelled'
      where r.id = ${swapId}
        and r.business_id = ${access.businessId}
        and r.requested_by_employee_id = ${access.employeeId}
        and r.status in ('pending', 'accepted')
      returning r.id, r.status
    `);
    if (rows.length === 0) {
      // Nothing was written, so telling the caller why is safe here: the
      // commit this return triggers has no state change to carry.
      const existing = await tx.execute(sql`
        select status, requested_by_employee_id
        from scheduling.shift_swap_request
        where id = ${swapId} and business_id = ${access.businessId}
      `);
      if (existing.rows.length === 0) return { error: 'not_found' as SwapError };
      return {
        error: (existing.rows[0].requested_by_employee_id === access.employeeId
          ? 'not_pending'
          : 'forbidden') as SwapError,
      };
    }

    await notifySwapEvent(tx, access.businessId, swapId, 'swap_withdrawn', access.employeeId);
    return { swap: { id: String(rows[0].id), status: rows[0].status as SwapStatus } };
  });
}

/**
 * Erasure's half of the swap flow (§2.5): every undecided request the
 * erased employee made or is named in is closed with the status a withdrawal
 * writes, so no later approval can put them on a shift. Runs in the erasure
 * transaction after the employee row is overwritten, which is what an approval
 * locks first (`decideSwap`). The other party is told as they would be by the
 * erased person withdrawing or declining; the erased one has no login left.
 */
export async function closeRequestsOfErased(
  tx: Tx,
  businessId: string,
  employeeId: string,
): Promise<void> {
  const { rows } = await tx.execute(sql`
    update scheduling.shift_swap_request
    set status = 'cancelled'
    where business_id = ${businessId}
      and status in ('pending', 'accepted')
      and ${employeeId} in (requested_by_employee_id, target_employee_id)
    returning id, requested_by_employee_id = ${employeeId} as withdrawn
  `);
  for (const row of rows) {
    await notifySwapEvent(
      tx,
      businessId,
      String(row.id),
      row.withdrawn === true ? 'swap_withdrawn' : 'swap_declined',
      employeeId,
    );
  }
}

/**
 * Undecided requests outlive the version they were made on (§3.1 "Next
 * version"). Runs in the publish transaction, after `supersededId` stopped
 * being the published schedule: each `pending` or `accepted` request on one of
 * its shifts moves to the same-slot shift of `periodId` — one the requester
 * still holds, for an offer, or one still open, for a claim — and keeps its
 * status, so an accepted request stays in the manager's queue. Where there is
 * no such shift, or it already has an undecided request of its own (one at a
 * time, `hasUndecidedRequest`), the request is closed and both parties are told.
 *
 * The superseded shifts are locked first, as every writer of a request locks
 * its shift (`lockShift`): an offer racing this publish then waits, and its
 * own read finds the shift no longer live.
 */
export async function carryOverRequests(
  tx: Tx,
  businessId: string,
  periodId: string,
  supersededId: string,
): Promise<void> {
  await tx.execute(sql`
    select 1 from scheduling.shift
    where period_id = ${supersededId} and business_id = ${businessId}
    for update
  `);
  const { rows } = await tx.execute(sql`
    select r.id, r.shift_id, r.requested_by_employee_id,
           r.requested_by_employee_id = r.target_employee_id as is_claim
    from scheduling.shift_swap_request r
    join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
    where r.business_id = ${businessId}
      and s.period_id = ${supersededId}
      and r.status in ('pending', 'accepted')
    order by lower(s.time_range), r.id
  `);

  for (const row of rows) {
    const holder = row.is_claim === true
      ? sql`da.employee_id is null`
      : sql`da.employee_id = ${String(row.requested_by_employee_id)}`;
    const match = await tx.execute(sql`
      select d.id
      from scheduling.shift s
      join scheduling.shift d
        on d.period_id = ${periodId} and d.business_id = s.business_id
        and d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range
      left join scheduling.shift_assignment da on da.shift_id = d.id and da.business_id = d.business_id
      where s.id = ${String(row.shift_id)} and s.business_id = ${businessId}
        and ${holder}
        and not exists (
          select 1 from scheduling.shift_swap_request o
          where o.shift_id = d.id and o.business_id = d.business_id
            and o.status in ('pending', 'accepted')
        )
      order by d.id
      limit 1
    `);

    if (match.rows.length > 0) {
      await tx.execute(sql`
        update scheduling.shift_swap_request set shift_id = ${String(match.rows[0].id)}
        where id = ${String(row.id)} and business_id = ${businessId}
      `);
    } else {
      await tx.execute(sql`
        update scheduling.shift_swap_request set status = 'cancelled'
        where id = ${String(row.id)} and business_id = ${businessId}
      `);
      // The manager published; neither employee did, so both are told (§3.7).
      await notifySwapEvent(tx, businessId, String(row.id), 'swap_closed', null);
    }
  }
}

/**
 * An approved claim or swap the new version does not keep (§3.1 "Next
 * version", ADR 0068 amendments). Runs in the publish transaction after
 * `carryOverRequests` locked the superseded shifts. An approval on a
 * published shift reaches its copy in the next draft (`approveInNextDraft`),
 * but not one the draft dropped, one the taker overlaps there, or one a later
 * draft edit gave away. Each request whose taker (the claimant, or the
 * swap's target) still holds the superseded shift, which has not started, and
 * holds no copy of it in `periodId` (`draftCopy`) is closed (`cancelled`),
 * and the taker and the location's managers are told (`swap_closed`). A
 * swap's giver is told too when the new version hands them a copy back; one
 * who works no copy is left out, as the undoing changes nothing for them. The
 * superseded shift keeps its holder: it is never edited.
 */
export async function closeDroppedApprovals(
  tx: Tx,
  businessId: string,
  periodId: string,
  supersededId: string,
): Promise<void> {
  const { rows } = await tx.execute(sql`
    update scheduling.shift_swap_request r
    set status = 'cancelled'
    from scheduling.shift s
    join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
    where r.business_id = ${businessId} and ${droppedApproval(periodId, supersededId)}
    returning r.id, r.requested_by_employee_id,
      r.requested_by_employee_id <> r.target_employee_id
        and not ${holdsCopy(periodId, sql`r.requested_by_employee_id`)} as giver_unaffected
  `);
  for (const row of rows) {
    // Leaving the giver out is passing them as the actor, whom no notice names.
    const leftOut = row.giver_unaffected === true ? String(row.requested_by_employee_id) : null;
    await notifySwapEvent(tx, businessId, String(row.id), 'swap_closed', leftOut);
  }
}
