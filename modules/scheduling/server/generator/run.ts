import { requireModuleAccess } from '@/lib/modules/access';
import { sql, type SQL } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { shiftAssignment, unfilledShift } from '@/db/schema/index';
import { runGenerator } from './core';
import { localParts } from '../../rules/zoned';
import { AccountingWindowTooShortError, loadSnapshot, PeriodNotFoundError, type TenantTx } from './load';
import { UnknownJurisdictionError } from '../../rules/jurisdiction';
import { materialiseDraft } from './materialise';
import { recordShiftsWhere } from '../shift-changes';
import type { GenerateScheduleResult, Snapshot } from './types';
import { lockStaffingDayPeriod, lockStaffingLocation } from '../staffing-day-lock';

export type { GenerateScheduleError, GenerateScheduleResult } from './types';

/**
 * How long a claim's run has to take the run lock (`runLock`) before a claim
 * nobody holds counts as dead.
 *
 * The claim is a row status, so a process that dies between claiming and
 * releasing — a crash, an OOM kill, a container swap mid-deploy — leaves the
 * period `generating` with nothing left to release it, and every edit of those
 * dates is refused as being prepared elsewhere. A live run holds the lock from
 * just after its claim until it commits or rolls back, and a dead one's lock
 * died with its connection, so a claim nobody holds is dead — once it is older
 * than the moment between the claim's commit and the run's first statement,
 * which this covers many times over.
 */
const STALE_CLAIM = '1 minute';

/** The transaction-level advisory lock a run of this period holds while it runs. */
const runLock = (periodId: SQL) => sql`hashtextextended('generate:' || ${periodId}::text, 0)`;

/**
 * A claim on the row aliased `row` old enough that its run, were it alive,
 * would hold `runLock` by now. It is dead when that lock is free, which only
 * trying it tells; a successful try holds the lock until the caller's
 * transaction ends, keeping a new run out until the claim is taken or released.
 */
function staleClaim(row: string): SQL {
  const r = sql.identifier(row);
  return sql`${r}.status = 'generating'
    and (${r}.generated_at is null or ${r}.generated_at < now() - ${STALE_CLAIM}::interval)`;
}

/**
 * Puts every claim of the tenant left by a dead run back to `draft`, so the
 * next read of a period after a crash shows it editable again without a run,
 * and the next read of the open shifts offers again the published ones a dead
 * run of their next version hid (`filledInNextDraft`). `draft` for the reason
 * the claim gives below; `generated_at` keeps
 * the dead claim's time, which nothing but the claim reads.
 *
 * Never waits, since it runs inside reads: a row another transaction holds is
 * skipped and left to a later read, and the lock is only tried on stale rows.
 */
export async function releaseDeadClaims(tx: TenantTx, businessId: string): Promise<void> {
  await tx.execute(sql`
    with stale as materialized (
      select p.id from scheduling.schedule_period p
      where p.business_id = ${businessId} and ${staleClaim('p')}
      order by p.id
      for no key update skip locked
    ), dead as (
      select id from stale where pg_try_advisory_xact_lock(${runLock(sql`id`)})
    )
    update scheduling.schedule_period p
    set status = 'draft'
    from dead
    where p.id = dead.id and p.business_id = ${businessId}
  `);
}

/**
 * Fill-only (§3.1 "Next version"): every shift that already has somebody is
 * locked for this run exactly as an override is — skipped by the core, its
 * hours counted as worked — so only open, non-override shifts are filled and
 * nobody the copy kept is moved. The database flag is untouched; a shift left
 * open on purpose is an override and stays open (§3.2).
 */
function lockAssigned(snapshot: Snapshot): Snapshot {
  const counted = new Set(snapshot.worked.map((w) => w.shiftId));
  return {
    ...snapshot,
    shifts: snapshot.shifts.map((s) => (s.assignedEmployeeId === null ? s : { ...s, isManualOverride: true })),
    worked: [
      ...snapshot.worked,
      ...snapshot.shifts.flatMap((s) =>
        s.assignedEmployeeId === null || counted.has(s.id)
          ? []
          : [{ employeeId: s.assignedEmployeeId, shiftId: s.id, start: s.start, end: s.end, breakMinutes: s.breakMinutes }]),
    ],
  };
}

/**
 * Generates one draft period end to end
 * (the project documentation §3.4).
 *
 * Synchronous and outside pg-boss on purpose: the manager is waiting on the
 * review screen, and §3.4 moves this to a background job only when generation
 * measurably lags.
 *
 * The claim is its own committed transaction so a competing run can see it.
 * Everything after it runs in one tenant transaction — materialising the draft's
 * shifts from staffing targets included, so a rebuild can never be left half
 * done — and a failure puts the period back to the status it held before the
 * claim, not a blanket `draft`, which would report an `idle` period as having a
 * draft that was never written.
 *
 * `businessId` is the caller's authority over this tenant, never a value from a
 * request body: every statement below trusts it, and RLS scopes the transaction
 * to it. The generate route derives it from `ownerAccess`.
 */
export async function generateSchedule({
  businessId,
  periodId,
  mode = 'fill',
  userId = null,
  range,
}: {
  businessId: string;
  periodId: string;
  /** Who started the run: the author of the shift changes it records. */
  userId?: string | null;
  /**
   * `fill` keeps every existing draft position and assignment; `all`
   * explicitly rebuilds from staffing targets. Idle legacy periods and empty
   * drafts are materialised before filling.
   */
  mode?: 'fill' | 'all';
  range?: { startDate: string; endDate: string };
}): Promise<GenerateScheduleResult> {
  // `for update` serialises two callers on the same row, so exactly one claims.
  // `generated_at` doubles as the claim timestamp: the success path sets it
  // again on completion, so its meaning to readers is unchanged.
  const claim = await withTenantContext(businessId, async (tx) => {
    const denied = requireModuleAccess('scheduling');
    if (denied) return denied;
    const { rows } = await tx.execute(sql`
      with target as (
        select
          p.id,
          p.status,
          p.generated_at,
          -- A stale claim's own prior status died with the run that took it,
          -- so draft stands in: it is what the release wrote before this
          -- change, and inferring more from the rows would be a rule no test
          -- can pin down.
          case
            when p.status <> 'generating' then p.status
            else 'draft'::scheduling.period_status
          end as restore_status,
          -- Any prepared draft has positions to keep. Empty or legacy idle
          -- periods still need staffing targets materialised first.
          exists (
              select 1 from scheduling.shift s
              where s.period_id = p.id and s.business_id = p.business_id
            ) as is_copy
        from scheduling.schedule_period p
        where p.id = ${periodId} and p.business_id = ${businessId}
        for update
      ),
      -- The clock, not the transaction's start: time spent waiting on the
      -- row lock above must not count towards STALE_CLAIM.
      claimed as (
        update scheduling.schedule_period p
        set status = 'generating', generated_at = clock_timestamp()
        from target t
        where p.id = t.id
          and p.business_id = ${businessId}
          and (
            t.status in ('idle', 'draft')
            -- case, so the lock is only tried on a stale claim.
            or case when ${staleClaim('t')} then pg_try_advisory_xact_lock(${runLock(sql`t.id`)}) else false end
          )
        returning t.restore_status, t.is_copy, extract(epoch from t.generated_at) as prior_generated_at,
          p.generated_at::text as claimed_at
      )
      select
        exists (select 1 from target) as found,
        (select restore_status from claimed) as restore_status,
        (select is_copy from claimed) as is_copy,
        (select prior_generated_at from claimed) as prior_generated_at,
        (select claimed_at from claimed) as claimed_at
    `);
    const row = rows[0];
    if (row.found !== true) return { state: 'missing' as const };
    if (row.restore_status === null) return { state: 'busy' as const };
    return {
      state: 'claimed' as const,
      restoreStatus: String(row.restore_status),
      fill: mode === 'fill' && row.is_copy === true && (row.restore_status === 'draft' || !!range),
      priorGeneratedAt:
        row.prior_generated_at === null ? null : new Date(Number(row.prior_generated_at) * 1000),
      // Exact to the microsecond, which a Date is not: it tells this claim from a later one.
      claimedAt: String(row.claimed_at),
    };
  });

  if ('error' in claim) return claim;
  if (claim.state === 'missing') return { error: 'period_not_found' };
  if (claim.state === 'busy') return { error: 'generation_in_progress' };

  try {
    return await withTenantContext(businessId, async (tx) => {
      // The run lock first, held until commit, so a read never takes this
      // claim for a dead run's. A claim whose run took longer than STALE_CLAIM
      // to get here may have been released or taken over meanwhile; it is
      // checked once the lock is held, when nobody else can, so no claim is
      // ever run twice.
      await tx.execute(sql`select pg_advisory_xact_lock(${runLock(sql`${periodId}::uuid`)})`);
      const { rows: held } = await tx.execute(sql`
        select location_id from scheduling.schedule_period
        where id = ${periodId} and business_id = ${businessId}
          and status = 'generating' and generated_at = ${claim.claimedAt}::timestamptz
      `);
      if (held.length === 0) return { error: 'generation_in_progress' as const };
      // The candidate pool, held until commit (§2.5). An erasure
      // updates the employee row, so one in flight is waited for and its row
      // then skipped, and one that starts later waits for this run — the same
      // guarantee `ownsEmployee` gives a direct-id write. The insert's own
      // foreign-key lock also stops an erasure's `for update`, but only from
      // the insert on: this lock covers the whole run. Id order, as the
      // retention sweep erases, so the two cannot deadlock. First, before
      // materialising: the override copy must see an erasure that committed
      // while this waited (ADR 0027), and taking employees before this
      // period's shifts is the order erasure takes them in.
      await tx.execute(sql`
        select id from public.employee
        where business_id = ${businessId} and erased_at is null
        order by id
        for share
      `);
      // Demand configuration serializes with materialization. Employee locks
      // precede venue and period locks, matching erasure and calendar writes.
      if (!await lockStaffingLocation(tx, businessId, String(held[0].location_id))) throw new PeriodNotFoundError();
      await lockStaffingDayPeriod(tx, businessId, periodId);
      // Before the snapshot: the shifts this writes are the ones the run fills.
      // Fill-only leaves the copied shifts exactly as they are.
      if (!claim.fill) await materialiseDraft(tx, businessId, periodId, userId);
      const snapshot = await loadSnapshot(tx, businessId, periodId);
      const locked = claim.fill ? lockAssigned(snapshot) : snapshot;
      const scoped = range ? { ...locked, shifts: locked.shifts.filter((shift) => {
        const day = localParts(shift.start, locked.timeZone).date;
        return day >= range.startDate && day <= range.endDate;
      }) } : locked;
      const result = runGenerator(scoped);

      // No stale assignments to clear first. Materialisation rebuilt every
      // non-override shift of the period, taking their assignments with them,
      // and left every override — with its own assignment — untouched (§3.2).
      // Fill-only assigns open shifts only, which have no assignment to clear.
      if (result.assignments.length > 0) {
        await tx.insert(shiftAssignment).values(
          result.assignments.map((a) => ({
            businessId,
            shiftId: a.shiftId,
            employeeId: a.employeeId,
          })),
        );
        await recordShiftsWhere(tx, businessId, userId, 'assign', sql`
          s.id = any(${sql.param(result.assignments.map((a) => a.shiftId))}::uuid[])`);
      }

      // Review shows unfilled shifts first and never omits one (§3.1 step 3),
      // so the reasons this run found outlive it (ADR 0010). Only the overrides
      // can still carry a row from an earlier run; their shifts survived the
      // rebuild, so the set is replaced rather than added to.
      await tx.execute(sql`
        delete from scheduling.unfilled_shift u
        using scheduling.shift s
        where u.shift_id = s.id
          and u.business_id = ${businessId}
          and s.business_id = ${businessId}
          and s.period_id = ${periodId}
          and s.id = any(${sql.param(scoped.shifts.map((shift) => shift.id))}::uuid[])
      `);
      if (result.unfilled.length > 0) {
        await tx.insert(unfilledShift).values(
          result.unfilled.map((u) => ({
            businessId,
            shiftId: u.shiftId,
            ...u.reasons,
          })),
        );
      }

      await tx.execute(sql`
        update scheduling.schedule_period
        set status = 'draft', generated_at = now()
        where id = ${periodId} and business_id = ${businessId}
      `);
      return { error: null, ...result };
    });
  } catch (error) {
    await releaseClaim(businessId, periodId, claim.restoreStatus, claim.priorGeneratedAt, claim.claimedAt);
    if (error instanceof PeriodNotFoundError) return { error: 'period_not_found' };
    if (error instanceof AccountingWindowTooShortError) {
      return { error: 'accounting_window_too_short' };
    }
    if (error instanceof UnknownJurisdictionError) return { error: 'unknown_jurisdiction' };
    throw error;
  }
}

/**
 * Separate transaction: the failed one has already rolled back.
 *
 * `generated_at` is restored along with the status. The claim overwrote it as
 * the claim timestamp, and leaving that behind would report a run that wrote
 * nothing as the period's last generation — the same kind of lie as restoring
 * `draft` onto a period that never had one.
 *
 * Only this run's own claim: the lock went with the rollback, so a claim
 * another run has taken over since is not this one's to release.
 */
async function releaseClaim(
  businessId: string,
  periodId: string,
  restoreStatus: string,
  priorGeneratedAt: Date | null,
  claimedAt: string,
): Promise<void> {
  await withTenantContext(businessId, async (tx) => {
    await tx.execute(sql`
      update scheduling.schedule_period
      set status = ${restoreStatus}::scheduling.period_status,
          generated_at = ${priorGeneratedAt}
      where id = ${periodId} and business_id = ${businessId} and status = 'generating'
        and generated_at = ${claimedAt}::timestamptz
    `);
  });
}
