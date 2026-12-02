import { sql, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { isOverlapViolation, type Tx } from '../../../db/tx';
import { uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import {
  employeeAccess, inLocationScope, readableEmployee, tenantStaffAccess,
  type OwnerAccessError, type OwnerRequest, type TenantStaffAccess,
} from './access';
import { historyChanges, historySnapshots, recordHistory, type HistoryStep } from './calendar-history-snapshot';
import { acknowledgeInput, assignInDraft, type DraftWarning } from './draft';
import { loadSnapshot } from './generator/load';
import { createNextVersionIn } from './periods';
import { precheckTarget, type FillingCandidate } from './precheck-read';
import { eligibleForShift, liveShift, lockShift, tenantTimeZone } from './swaps';
import { notifyCover } from './notifications/cover-notify';
import { declineClaimsOfCoveredShift } from './cover-claims';
import { rankCoverCandidates } from '../rules/cover-rank';
import { fallbackTarget, hoursTarget } from '../rules/hours-wish';

// Ask to cover (ADR 0068): a manager asks one or more people to take
// an open shift of a published schedule, a person answers their own request,
// and only the manager's confirmation, after every check is made again, puts
// anyone on the shift, in the next version's draft. Asking or accepting never
// fills anything. Notifications are enqueued inside each changing
// transaction, and undecided requests carry over at publish
// (`carryOverCover`, `cover-carry-over.ts`).

export type CoverStatus = 'pending' | 'accepted' | 'declined' | 'withdrawn' | 'expired' | 'confirmed';

/**
 * - `shift_unavailable` — not an open shift of the current published schedule
 *   any more (superseded, ended), or a period the next version cannot be made of.
 * - `shift_in_past` — it has started; nobody is asked for or confirmed on it.
 * - `shift_already_filled` — it, or its copy in the next version's draft, has
 *   somebody.
 * - `already_asked` — this person has an undecided request for it.
 * - `not_eligible` — not at its location in its role, left by its start, or no
 *   login to answer with.
 * - `cover_expired` — the request was not answered or confirmed before `expires_at`.
 * - `cover_closed` — it was declined, withdrawn, expired or confirmed already.
 * - `draft_required` — confirming would create the next version's draft, and
 *   the request did not say `createDraft: true` (as Find someone confirms first).
 * - `changed` — the next version's draft no longer has this shift's slot.
 */
export type CoverError =
  | OwnerAccessError
  | 'invalid_request'
  | 'invalid_id'
  | 'unknown_employee'
  | 'shift_unavailable'
  | 'shift_in_past'
  | 'shift_already_filled'
  | 'already_asked'
  | 'not_eligible'
  | 'cover_expired'
  | 'cover_closed'
  | 'not_pending'
  | 'not_accepted'
  | 'draft_required'
  | 'changed'
  | 'erased'
  | 'period_not_draft'
  | 'shift_overlap'
  | 'candidate_unavailable';

export type CoverRequestView = {
  id: string;
  status: CoverStatus;
  shiftId: string;
  employeeId: string;
  employeeName: string;
  /** ISO 8601 instants. */
  expiresAt: string;
  createdAt: string;
  respondedAt: string | null;
  decidedAt: string | null;
};

export type CoverCandidate = FillingCandidate & {
  hoursTarget: number;
  /** Has a login to answer with and no undecided request for this shift. */
  canAsk: boolean;
  /** Their undecided request for this shift, if any. */
  request: { id: string; status: CoverStatus } | null;
};

export type MyCoverRequest = {
  id: string;
  status: CoverStatus;
  shiftId: string;
  startsAt: string;
  endsAt: string;
  expiresAt: string;
  locationName: string;
  roleName: string;
};

const uuidValue = z.string().regex(uuidPattern);
const askInput = z.object({
  employeeId: uuidValue,
  /** Never later than the shift's start, which it defaults to. */
  expiresAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)).optional(),
}).strict();
const decideInput = z.object({
  decision: z.enum(['confirm', 'withdraw']),
  acknowledge: acknowledgeInput,
  /** The manager confirmed that a draft of the next version will be created (§3.9 Find someone). */
  createDraft: z.boolean().optional(),
}).strict();
const respondInput = z.object({ decision: z.enum(['accept', 'decline']) }).strict();

/** What a request reads as: an undecided one past its expiry is expired, whether or not a writer stamped it. */
const effectiveStatus = sql`case when r.status in ('pending', 'accepted') and r.expires_at <= now() then 'expired' else r.status::text end`;
const undecided = sql`r.status in ('pending', 'accepted') and r.expires_at > now()`;

/** Carries a refusal out of a transaction it rolls back: a refused confirmation leaves no draft behind. */
class Rollback extends Error {
  constructor(readonly result: { error: CoverError; warnings?: DraftWarning[] }) {
    super(result.error);
  }
}

type Opening = {
  periodId: string;
  locationId: string;
  roleId: string;
  interval: { start: Date; end: Date; breakMinutes: number };
  refusal: CoverError | null;
};

/** A shift as Ask to cover reads it: open, of the current published schedule, not started. */
async function opening(tx: Tx, businessId: string, shiftId: string, periodId?: string): Promise<Opening | null> {
  const { rows } = await tx.execute(sql`
    select s.period_id, s.location_id, s.role_id, s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at,
      (${liveShift}) as live, lower(s.time_range) <= now() as started,
      exists (select 1 from scheduling.shift_assignment a where a.shift_id = s.id and a.business_id = s.business_id) as filled
    from scheduling.shift s
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    where s.id = ${shiftId} and s.business_id = ${businessId}
      ${periodId === undefined ? sql`` : sql`and s.period_id = ${periodId}`}
  `);
  const row = rows[0];
  if (!row) return null;
  return {
    periodId: String(row.period_id),
    locationId: String(row.location_id),
    roleId: String(row.role_id),
    interval: { start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000), breakMinutes: Number(row.break_minutes) },
    refusal: row.live !== true ? 'shift_unavailable' : row.started === true ? 'shift_in_past' : row.filled === true ? 'shift_already_filled' : null,
  };
}

/**
 * The published shift's copy in the next version, when that version exists:
 * the same slot (location, role, exact times), an open copy first, as
 * `createNextVersion` matches it. `shiftId` is null when the draft dropped it.
 */
async function nextVersionCopy(
  tx: Tx, businessId: string, shiftId: string,
): Promise<{ periodId: string; status: string; shiftId: string | null; filled: boolean } | null> {
  const { rows } = await tx.execute(sql`
    select n.id as period_id, n.status, d.id as shift_id, da.id is not null as filled
    from scheduling.shift s
    join scheduling.schedule_period n on n.previous_version_id = s.period_id and n.business_id = s.business_id
    left join scheduling.shift d
      on d.period_id = n.id and d.business_id = s.business_id
      and d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range
    left join scheduling.shift_assignment da on da.shift_id = d.id and da.business_id = d.business_id
    where s.id = ${shiftId} and s.business_id = ${businessId}
    order by (d.id is not null and da.id is null) desc, (d.lineage_id = s.lineage_id) desc, d.id nulls last
    limit 1
  `);
  const row = rows[0];
  if (!row) return null;
  return { periodId: String(row.period_id), status: String(row.status), shiftId: row.shift_id == null ? null : String(row.shift_id), filled: row.filled === true };
}

const toView = (row: Record<string, unknown>): CoverRequestView => ({
  id: String(row.id),
  status: row.effective_status as CoverStatus,
  shiftId: String(row.shift_id),
  employeeId: String(row.employee_id),
  employeeName: personName({ firstName: String(row.first_name), lastName: String(row.last_name) }),
  expiresAt: new Date(String(row.expires_at)).toISOString(),
  createdAt: new Date(String(row.created_at)).toISOString(),
  respondedAt: row.responded_at == null ? null : new Date(String(row.responded_at)).toISOString(),
  decidedAt: row.decided_at == null ? null : new Date(String(row.decided_at)).toISOString(),
});

async function requestsFor(tx: Tx, businessId: string, shiftId: string): Promise<CoverRequestView[]> {
  const { rows } = await tx.execute(sql`
    select r.id, ${effectiveStatus} as effective_status, r.shift_id, r.employee_id, r.expires_at, r.created_at,
      r.responded_at, r.decided_at, e.first_name, e.last_name
    from scheduling.cover_request r
    join public.employee e on e.id = r.employee_id and e.business_id = r.business_id
    where r.business_id = ${businessId} and r.shift_id = ${shiftId}
    order by r.created_at desc, r.id
  `);
  return rows.map(toView);
}

/**
 * The published shift a screen's shift stands for, or null: itself on a
 * published period, and on the next version's draft the published shift it
 * was copied from (same lineage and slot), so Overview and the calendar, which
 * show that draft once it exists, ask about the shift the person would answer
 * for. Null when the draft added it, or no version was ever published: nothing
 * published to ask about yet. The reads behind Ask to cover use it to offer the
 * action only where this resolves.
 */
export const publishedSourceOf = (shiftId: SQLWrapper) => sql`(
  select ps.id from scheduling.shift cs
  join scheduling.schedule_period cp on cp.id = cs.period_id and cp.business_id = cs.business_id
  join scheduling.schedule_period pp on pp.business_id = cp.business_id and pp.status = 'published'
    and pp.id = case when cp.status = 'draft' then cp.previous_version_id else cp.id end
  join scheduling.shift ps on ps.period_id = pp.id and ps.business_id = cs.business_id
    and ps.lineage_id = cs.lineage_id and ps.location_id = cs.location_id
    and ps.role_id = cs.role_id and ps.time_range = cs.time_range
  where cs.id = ${shiftId}
  order by ps.id = cs.id desc, ps.id limit 1
)`;

async function publishedSource(tx: Tx, businessId: string, periodId: string, shiftId: string): Promise<{ periodId: string; shiftId: string } | null> {
  const { rows } = await tx.execute(sql`
    select coalesce(ps.period_id, s.period_id) as period_id, coalesce(ps.id, s.id) as shift_id
    from scheduling.shift s
    left join scheduling.shift ps on ps.id = ${publishedSourceOf(sql`s.id`)} and ps.business_id = s.business_id
    where s.id = ${shiftId} and s.business_id = ${businessId} and s.period_id = ${periodId}
  `);
  return rows[0] ? { periodId: String(rows[0].period_id), shiftId: String(rows[0].shift_id) } : null;
}

/**
 * The ranked people a manager may ask to cover one open published shift, and
 * the requests already made for it. Ranked by `rankCoverCandidates` from the
 * schedule editor's own precheck, read against the version a confirmation
 * would write to: the next version's draft when there is one, else the
 * published schedule it would be copied from.
 */
export async function coverCandidates(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
): Promise<{
  candidates: CoverCandidate[]; requests: CoverRequestView[];
  /** The published shift asked about: the one to `POST` asks to, whichever version's shift was named. */
  shift: { periodId: string; shiftId: string };
  window?: { start: string; end: string; timeZone: string };
} | { error: CoverError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const source = await publishedSource(tx, access.businessId, periodId, shiftId);
    if (!source) return { error: 'not_found' as CoverError };
    ({ periodId, shiftId } = source);
    const open = await opening(tx, access.businessId, shiftId, periodId);
    if (!open) return { error: 'not_found' as CoverError };
    if (!inLocationScope(access, open.locationId)) return { error: 'forbidden' as CoverError };
    if (open.refusal) return { error: open.refusal };

    let target = { periodId, shiftId };
    const next = await nextVersionCopy(tx, access.businessId, shiftId);
    if (next?.status === 'draft') {
      if (!next.shiftId) return { error: 'changed' as CoverError };
      if (next.filled) return { error: 'shift_already_filled' as CoverError };
      target = { periodId: next.periodId, shiftId: next.shiftId };
    }

    const precheck = await precheckTarget(tx, access, target.periodId,
      { locationId: open.locationId, roleId: open.roleId, interval: open.interval }, target.shiftId);
    const snapshot = await loadSnapshot(tx, access.businessId, target.periodId);
    const fallback = fallbackTarget(snapshot.employees);
    const targets = new Map(snapshot.employees.map((person) => [person.id, hoursTarget(person, fallback)]));
    const ids = (precheck.candidates ?? []).map((candidate) => candidate.id);
    const { rows: logins } = await tx.execute(sql`
      select e.id from public.employee e
      where e.business_id = ${access.businessId} and e.id = any(${sql.param(ids)}::uuid[])
        and e.user_id is not null
        and exists (select 1 from public.membership m where m.business_id = e.business_id and m.user_id = e.user_id)
    `);
    const canAnswer = new Set(logins.map((row) => String(row.id)));
    const requests = await requestsFor(tx, access.businessId, shiftId);
    const waiting = new Map(requests.filter((r) => r.status === 'pending' || r.status === 'accepted').map((r) => [r.employeeId, r]));

    const candidates = rankCoverCandidates((precheck.candidates ?? []).map((candidate): CoverCandidate => {
      const asked = waiting.get(candidate.id);
      return {
        ...candidate,
        hoursTarget: targets.get(candidate.id) ?? fallback,
        canAsk: canAnswer.has(candidate.id) && !asked,
        request: asked ? { id: asked.id, status: asked.status } : null,
      };
    }));
    return { candidates, requests, shift: source, window: precheck.window };
  });
}

/**
 * The manager asks one person to cover an open shift of the current published
 * schedule. Writes one `pending` request and nothing else: the shift stays
 * open, in the published version and in any draft of the next one.
 *
 * Who may be asked is checked here (the location and role, not left by its
 * start, a login to answer with); the scheduling rules are the ranked list's
 * advice now and the confirmation's check later.
 */
export async function askToCover(
  request: OwnerRequest,
  periodId: string,
  shiftId: string,
  input: unknown,
): Promise<{ cover: { id: string; status: CoverStatus; expiresAt: string } } | { error: CoverError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId) || !uuidPattern.test(shiftId)) return { error: 'invalid_id' };
  const parsed = askInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { employeeId, expiresAt } = parsed.data;
  if (expiresAt && expiresAt <= new Date()) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const seen = await opening(tx, access.businessId, shiftId, periodId);
    if (!seen) return { error: 'not_found' as CoverError };
    if (!inLocationScope(access, seen.locationId)) return { error: 'forbidden' as CoverError };
    // The person before the shift (ADR 0027): an erasure in flight is waited
    // for and then seen, and one that starts later finds this request to withdraw.
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: (readable === 'not_found' ? 'unknown_employee' : readable) as CoverError };
    // Every writer of this shift's requests takes the shift first (`lockShift`).
    await lockShift(tx, access.businessId, shiftId);
    const open = await opening(tx, access.businessId, shiftId, periodId);
    if (!open) return { error: 'not_found' as CoverError };
    if (open.refusal) return { error: open.refusal };
    const next = await nextVersionCopy(tx, access.businessId, shiftId);
    if (next?.status === 'draft' && (!next.shiftId || next.filled)) {
      return { error: (next.shiftId ? 'shift_already_filled' : 'changed') as CoverError };
    }

    if (!await eligibleForShift(tx, access.businessId, employeeId, shiftId)) return { error: 'not_eligible' as CoverError };
    const { rows: login } = await tx.execute(sql`
      select 1 from public.employee e
      where e.id = ${employeeId} and e.business_id = ${access.businessId} and e.user_id is not null
        and exists (select 1 from public.membership m where m.business_id = e.business_id and m.user_id = e.user_id)
    `);
    if (login.length === 0) return { error: 'not_eligible' as CoverError };

    // Stamp what has expired, so the one-undecided-ask index admits a new one.
    await tx.execute(sql`
      update scheduling.cover_request set status = 'expired'
      where business_id = ${access.businessId} and shift_id = ${shiftId}
        and status in ('pending', 'accepted') and expires_at <= now()
    `);
    const { rows: asked } = await tx.execute(sql`
      select 1 from scheduling.cover_request
      where business_id = ${access.businessId} and shift_id = ${shiftId} and employee_id = ${employeeId}
        and status in ('pending', 'accepted')
    `);
    if (asked.length > 0) return { error: 'already_asked' as CoverError };

    const expiry = expiresAt && expiresAt < open.interval.start ? expiresAt : open.interval.start;
    const { rows } = await tx.execute(sql`
      insert into scheduling.cover_request (business_id, shift_id, employee_id, requested_by_user_id, expires_at)
      values (${access.businessId}, ${shiftId}, ${employeeId}, ${access.userId}, ${expiry.toISOString()}::timestamptz)
      returning id, status, expires_at
    `);
    await notifyCover(tx, access.businessId, [String(rows[0].id)], 'cover_requested', access.userId);
    return { cover: { id: String(rows[0].id), status: rows[0].status as CoverStatus, expiresAt: new Date(String(rows[0].expires_at)).toISOString() } };
  });
}

/**
 * The manager's decision: withdraw an undecided request, or confirm an
 * accepted one.
 *
 * Confirming is the only step that puts anybody on a shift, and it does so as
 * Find someone does for a published gap: in the next version's draft, made
 * now when it does not exist yet (only with `createDraft: true`), through the
 * draft's own assignment write, so every rule is checked again against the
 * current schedule and a broken one must be acknowledged by name. The
 * published schedule is not written; the person works the shift once the
 * draft is published. A refusal rolls everything back, a new draft included.
 *
 * Locks, in the order the claim and calendar-assignment paths take them: the
 * person, the next version (its holders, the venue, then its row), the
 * published shift, the request, the draft's shift.
 */
export async function decideCover(
  request: OwnerRequest,
  requestId: string,
  input: unknown,
): Promise<{ cover: { id: string; status: CoverStatus }; periodId?: string; shiftId?: string; warnings?: DraftWarning[]; history?: { id: string | null; steps: HistoryStep[] } } | { error: CoverError; warnings?: DraftWarning[] }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(requestId)) return { error: 'invalid_id' };
  const parsed = decideInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { decision, acknowledge, createDraft } = parsed.data;

  try {
    return await withTenantContext(access.businessId, async (tx) => {
      const { rows } = await tx.execute(sql`
        select r.shift_id, r.employee_id, s.period_id, s.location_id, e.user_id
        from scheduling.cover_request r
        join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
        join public.employee e on e.id = r.employee_id and e.business_id = r.business_id
        where r.id = ${requestId} and r.business_id = ${access.businessId}
      `);
      const found = rows[0];
      if (!found) return { error: 'not_found' as CoverError };
      // The location decides the authority before the status does (§3.6).
      if (!inLocationScope(access, String(found.location_id))) return { error: 'forbidden' as CoverError };
      return decision === 'withdraw'
        ? withdraw(tx, access, requestId)
        : confirm(tx, access, requestId, {
          shiftId: String(found.shift_id), employeeId: String(found.employee_id), periodId: String(found.period_id),
          locationId: String(found.location_id), userId: found.user_id == null ? null : String(found.user_id),
        }, acknowledge ?? [], createDraft === true);
    });
  } catch (error) {
    if (error instanceof Rollback) return error.result;
    if (isOverlapViolation(error)) return { error: 'shift_overlap' };
    throw error;
  }
}

async function withdraw(tx: Tx, access: TenantStaffAccess, requestId: string) {
  const { rows } = await tx.execute(sql`
    update scheduling.cover_request r
    set status = 'withdrawn', decided_by_user_id = ${access.userId}, decided_at = now()
    where r.id = ${requestId} and r.business_id = ${access.businessId} and ${undecided}
    returning r.id, r.status
  `);
  if (rows.length > 0) {
    await notifyCover(tx, access.businessId, [requestId], 'cover_withdrawn', access.userId);
    return { cover: { id: String(rows[0].id), status: rows[0].status as CoverStatus } };
  }
  return { error: await closedReason(tx, access.businessId, requestId) };
}

/** Why an undecided-only write found nothing: stamps an expiry it met, so reads and the index agree. */
async function closedReason(tx: Tx, businessId: string, requestId: string): Promise<CoverError> {
  const { rows } = await tx.execute(sql`
    update scheduling.cover_request set status = 'expired'
    where id = ${requestId} and business_id = ${businessId}
      and status in ('pending', 'accepted') and expires_at <= now()
    returning id
  `);
  return rows.length > 0 ? 'cover_expired' : 'cover_closed';
}

async function confirm(
  tx: Tx,
  access: TenantStaffAccess,
  requestId: string,
  found: { shiftId: string; employeeId: string; periodId: string; locationId: string; userId: string | null },
  acknowledge: readonly DraftWarning[],
  createDraft: boolean,
) {
  // A location manager does not confirm themselves onto a shift (§3.8).
  if (access.role === 'location_manager' && found.userId === access.userId) return { error: 'forbidden' as CoverError };

  // The person first (ADR 0027), as an assignment takes them: a concurrent
  // erasure has committed and is seen, or waits and then withdraws nothing
  // undecided, and takes them off the draft shift this writes.
  const { rows: person } = await tx.execute(sql`
    select erased_at is not null as erased from public.employee
    where id = ${found.employeeId} and business_id = ${access.businessId}
    for update
  `);
  if (person[0]?.erased === true) return { error: 'erased' as CoverError };

  // A cheap refusal before any write; the decision itself is re-read under its lock below.
  const { rows: seen } = await tx.execute(sql`
    select r.status, r.expires_at <= now() as expired from scheduling.cover_request r
    where r.id = ${requestId} and r.business_id = ${access.businessId}
  `);
  if (seen[0].status !== 'accepted') return { error: (seen[0].status === 'pending' ? 'not_accepted' : 'cover_closed') as CoverError };
  if (seen[0].expired === true) return { error: await closedReason(tx, access.businessId, requestId) };

  // The next version, as Find someone makes it for a published gap: only once
  // the manager confirmed that a draft will be created.
  const { rows: existing } = await tx.execute(sql`
    select 1 from scheduling.schedule_period n
    where n.business_id = ${access.businessId} and n.previous_version_id = ${found.periodId}
  `);
  if (existing.length === 0 && !createDraft) return { error: 'draft_required' as CoverError };
  const next = await createNextVersionIn(tx, access, found.periodId, found.shiftId);
  if ('error' in next) throw new Rollback({ error: next.error === 'not_published' ? 'shift_unavailable' : next.error as CoverError });
  if (!next.shiftId) throw new Rollback({ error: 'changed' });
  const draftId = next.period.id;
  const draftShiftId = next.shiftId;

  // Held through the write: publish and generation claim this row too.
  const { rows: draft } = await tx.execute(sql`
    select status from scheduling.schedule_period
    where id = ${draftId} and business_id = ${access.businessId}
    for update
  `);
  if (draft[0]?.status !== 'draft') throw new Rollback({ error: 'period_not_draft' });

  // The published shift: still an open, live, future opening. Its lock is the
  // one every writer of its requests takes, claims included.
  await lockShift(tx, access.businessId, found.shiftId);
  const open = await opening(tx, access.businessId, found.shiftId);
  if (!open || open.refusal) throw new Rollback({ error: open?.refusal ?? 'not_found' });

  const { rows: current } = await tx.execute(sql`
    select r.status, r.expires_at <= now() as expired from scheduling.cover_request r
    where r.id = ${requestId} and r.business_id = ${access.businessId}
    for update
  `);
  if (current[0].status !== 'accepted') throw new Rollback({ error: current[0].status === 'pending' ? 'not_accepted' : 'cover_closed' });
  if (current[0].expired === true) throw new Rollback({ error: 'cover_expired' });

  // The draft's copy: still open, as the quick fill requires (`onlyIfOpen`).
  await tx.execute(sql`select id from scheduling.shift where business_id = ${access.businessId} and id = ${draftShiftId} for update`);
  const before = await historySnapshots(tx, access.businessId, draftId);
  const assigned = await assignInDraft(tx, access, draftId, draftShiftId, found.employeeId, true, acknowledge);
  if ('error' in assigned) throw new Rollback({ error: assigned.error as CoverError, ...(assigned.warnings ? { warnings: assigned.warnings } : {}) });
  const history = await recordHistory(tx, access.businessId, access.userId,
    historyChanges(before, await historySnapshots(tx, access.businessId, draftId), new Set([draftShiftId])));

  await tx.execute(sql`
    update scheduling.cover_request
    set status = 'confirmed', decided_by_user_id = ${access.userId}, decided_at = now()
    where id = ${requestId} and business_id = ${access.businessId}
  `);
  // The shift is covered: nobody else's undecided request for it can be confirmed.
  const { rows: others } = await tx.execute(sql`
    update scheduling.cover_request
    set status = 'withdrawn', decided_by_user_id = ${access.userId}, decided_at = now()
    where business_id = ${access.businessId} and shift_id = ${found.shiftId} and id <> ${requestId}
      and status in ('pending', 'accepted') and expires_at > now()
    returning id
  `);
  // Told now, in this transaction; the assignment itself reaches them with the publish (§3.1).
  await notifyCover(tx, access.businessId, [requestId], 'cover_confirmed', access.userId);
  await notifyCover(tx, access.businessId, others.map((row) => String(row.id)), 'cover_withdrawn', access.userId);
  // And nobody's claim on the published shift can be approved now.
  await declineClaimsOfCoveredShift(tx, access.businessId, found.shiftId, found.employeeId, access.userId);
  return {
    cover: { id: requestId, status: 'confirmed' as CoverStatus },
    periodId: draftId, shiftId: draftShiftId, warnings: assigned.warnings, history,
  };
}

/**
 * The employee's undecided requests: open shifts of the current published
 * schedule that have not started, asked of them and not yet expired.
 */
export async function listMyCoverRequests(
  request: OwnerRequest,
): Promise<{ requests: MyCoverRequest[]; timeZone: string } | { error: CoverError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select r.id, r.status, r.shift_id, r.expires_at,
        extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at,
        l.name as location_name, ro.name as role_name
      from scheduling.cover_request r
      join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role ro on ro.id = s.role_id and ro.business_id = s.business_id
      where r.business_id = ${access.businessId} and r.employee_id = ${access.employeeId}
        and ${undecided} and ${liveShift} and lower(s.time_range) > now()
        and not exists (select 1 from scheduling.shift_assignment a where a.shift_id = s.id and a.business_id = s.business_id)
      order by lower(s.time_range), r.id
    `);
    return {
      timeZone: await tenantTimeZone(tx, access.businessId),
      requests: rows.map((row): MyCoverRequest => ({
        id: String(row.id),
        status: row.status as CoverStatus,
        shiftId: String(row.shift_id),
        startsAt: new Date(Number(row.starts_at) * 1000).toISOString(),
        endsAt: new Date(Number(row.ends_at) * 1000).toISOString(),
        expiresAt: new Date(String(row.expires_at)).toISOString(),
        locationName: String(row.location_name),
        roleName: String(row.role_name),
      })),
    };
  });
}

/**
 * The asked person's answer to their own request. Accepting says they are
 * willing and moves the request to the manager; it fills nothing. Declining
 * ends it, also after accepting, until the manager has confirmed.
 */
export async function respondToCover(
  request: OwnerRequest,
  requestId: string,
  input: unknown,
): Promise<{ cover: { id: string; status: CoverStatus } } | { error: CoverError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(requestId)) return { error: 'invalid_id' };
  const parsed = respondInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const accepting = parsed.data.decision === 'accept';

  return withTenantContext(access.businessId, async (tx) => {
    // Their own row before the shift (ADR 0027), as a claim takes it.
    await tx.execute(sql`
      select id from public.employee where id = ${access.employeeId} and business_id = ${access.businessId} for share
    `);
    const { rows: mine } = await tx.execute(sql`
      select shift_id from scheduling.cover_request
      where id = ${requestId} and business_id = ${access.businessId} and employee_id = ${access.employeeId}
    `);
    // Another person's request reads as missing: nobody learns it exists.
    if (mine.length === 0) return { error: 'not_found' as CoverError };
    const shiftId = String(mine[0].shift_id);
    await lockShift(tx, access.businessId, shiftId);
    if (accepting) {
      const open = await opening(tx, access.businessId, shiftId);
      if (!open || open.refusal) return { error: open?.refusal ?? 'not_found' };
    }

    const { rows } = await tx.execute(sql`
      update scheduling.cover_request r
      set status = ${accepting ? 'accepted' : 'declined'}, responded_at = now()
      where r.id = ${requestId} and r.business_id = ${access.businessId} and r.employee_id = ${access.employeeId}
        and ${undecided} and ${accepting ? sql`r.status = 'pending'` : sql`true`}
      returning r.id, r.status
    `);
    if (rows.length > 0) {
      await notifyCover(tx, access.businessId, [requestId], accepting ? 'cover_accepted' : 'cover_declined', access.userId);
      return { cover: { id: String(rows[0].id), status: rows[0].status as CoverStatus } };
    }
    const reason = await closedReason(tx, access.businessId, requestId);
    return { error: reason === 'cover_closed' && accepting ? 'not_pending' as CoverError : reason };
  });
}

/**
 * Erasure's half (§2.5, ADR 0027, 0068): every undecided request asking the
 * erased person is withdrawn, so no confirmation can put them on a shift. Runs
 * in the erasure transaction after the employee row is overwritten, which is
 * what a confirmation locks first. Nobody is told: the request was never
 * theirs to answer for anyone else.
 */
export async function withdrawCoverOfErased(tx: Tx, businessId: string, employeeId: string): Promise<void> {
  await tx.execute(sql`
    update scheduling.cover_request
    set status = 'withdrawn', decided_at = now()
    where business_id = ${businessId} and employee_id = ${employeeId}
      and status in ('pending', 'accepted')
  `);
}

