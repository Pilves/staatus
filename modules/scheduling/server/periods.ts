import { and, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { location, schedulePeriod } from '../../../db/schema/index';
import { inLocationScope, locationScope, tenantStaffAccess, type TenantStaffAccess } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import type { Tx } from '../../../db/tx';
import { z } from 'zod';
import { materialiseDraft } from './generator/materialise';
import { releaseDeadClaims } from './generator/run';
import { recordShiftStates, shiftStates } from './shift-changes';
import { schedulingAccountingDates } from '@/lib/people/accounting-period';
import { leftBy } from '@/lib/people/left';
import { lockStaffingLocation } from './staffing-day-lock';

export type PeriodSummary = {
  id: string;
  locationId: string;
  startDate: string;
  endDate: string;
  status: 'idle' | 'generating' | 'draft' | 'published' | 'superseded';
  version: number;
  previousVersionId: string | null;
  createdAt: string;
};

type PeriodError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'unknown_location'
  | 'period_exists' | 'period_overlap' | 'accounting_window_too_short' | 'not_published' | 'not_deletable';

const periodInput = z.object({
  locationId: z.string().regex(uuidPattern),
  startDate: isoDateValue,
  endDate: isoDateValue,
}).strict().refine(({ startDate, endDate }) => endDate >= startDate);

const columns = {
  id: schedulePeriod.id,
  locationId: schedulePeriod.locationId,
  startDate: schedulePeriod.startDate,
  endDate: schedulePeriod.endDate,
  status: schedulePeriod.status,
  version: schedulePeriod.version,
  previousVersionId: schedulePeriod.previousVersionId,
  createdAt: schedulePeriod.createdAt,
};

/**
 * Creates a schedule period. When a published period exists for the same
 * location + range, writes version = prior.version + 1 and links previousVersionId
 * so WP5 can copy manual-override shifts from the chain (§3.1 step 2).
 */
export async function createPeriod(
  request: OwnerRequest,
  input: unknown,
): Promise<{ period: PeriodSummary } | { error: PeriodError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  const parsed = periodInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  // Refused before the location is read: a manager must not learn from the
  // error which ids exist outside the locations they manage (§3.6).
  if (!inLocationScope(access, parsed.data.locationId)) return { error: 'forbidden' };

  return withTenantContext(access.businessId, (tx) => createPeriodIn(tx, access, parsed.data));
}

/**
 * `createPeriod` inside a caller's transaction, after its input and scope
 * checks, so a calendar assignment can create its day and fill it as one write
 * that a refusal rolls back whole. The location lock comes first,
 * as in every caller.
 */
export async function createPeriodIn(
  tx: Tx,
  access: TenantStaffAccess,
  { locationId, startDate, endDate }: { locationId: string; startDate: string; endDate: string },
): Promise<{ period: PeriodSummary } | { error: PeriodError }> {
  // Verify the location belongs to this tenant.
  const [loc] = await tx
    .select({ id: location.id, accountingPeriodWeeks: location.accountingPeriodWeeks })
    .from(location)
    .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)))
    // Different overlapping ranges have no shared unique key; serialize their checks.
    .for('no key update');
  if (!loc) return { error: 'unknown_location' as PeriodError };

  // The generator measures hours over the accounting window ending on the
  // period's last day (`generator/load.ts`); a period longer than that window
  // can never be generated, so it is refused here with the generator's own
  // error rather than saved and refused at the first Generate click.
  if (startDate < schedulingAccountingDates(endDate, loc.accountingPeriodWeeks).from) return { error: 'accounting_window_too_short' as PeriodError };

  // The highest version for this range, whatever its status. Filtering to
  // `published` here looked right but could only ever produce a version that
  // already exists: with a draft v1 in place it computes v1 again and the
  // insert violates `schedule_period_lock_target_uq`, which the route turns
  // into a 503 on an ordinary double-click.
  const [latest] = await tx
    .select({
      id: schedulePeriod.id,
      version: schedulePeriod.version,
      status: schedulePeriod.status,
    })
    .from(schedulePeriod)
    .where(
      and(
        eq(schedulePeriod.businessId, access.businessId),
        eq(schedulePeriod.locationId, locationId),
        eq(schedulePeriod.startDate, startDate),
        eq(schedulePeriod.endDate, endDate),
      ),
    )
    .orderBy(desc(schedulePeriod.version))
    .limit(1);

  // A published version is superseded by the next one (§3.1 step 2). One that
  // is still in flight is not: a second period for the same dates would
  // compete with it, and only one of the two could ever publish.
  if (latest && latest.status !== 'published') return { error: 'period_exists' as PeriodError };

  // A period must not straddle another one at the same location: two
  // schedules for the same day would both claim its demand, and the hours
  // rules would be judged twice. Versions share an exact range and are
  // handled above, so only a *different* overlapping range is refused. An
  // exclusion constraint cannot express this (versions overlap by design),
  // so the check lives here, inside the tenant transaction.
  const [overlapping] = await tx
    .select({ id: schedulePeriod.id })
    .from(schedulePeriod)
    .where(
      and(
        eq(schedulePeriod.businessId, access.businessId),
        eq(schedulePeriod.locationId, locationId),
        lte(schedulePeriod.startDate, endDate),
        gte(schedulePeriod.endDate, startDate),
        or(ne(schedulePeriod.startDate, startDate), ne(schedulePeriod.endDate, endDate)),
      ),
    )
    .limit(1);
  if (overlapping) return { error: 'period_overlap' as PeriodError };

  const [created] = await tx
    .insert(schedulePeriod)
    .values({
      businessId: access.businessId,
      locationId,
      startDate,
      endDate,
      status: latest ? 'idle' : 'draft',
      version: latest ? latest.version + 1 : 1,
      previousVersionId: latest?.id ?? null,
    })
    // Two owners racing for the same next version contend on the lock-target
    // index rather than on the read above; the loser is told, not crashed.
    .onConflictDoNothing({
      target: [
        schedulePeriod.businessId,
        schedulePeriod.locationId,
        schedulePeriod.startDate,
        schedulePeriod.endDate,
        schedulePeriod.version,
      ],
    })
    .returning(columns);
  if (!created) return { error: 'period_exists' as PeriodError };

  // New positions and their draft commit together; no assignments or jobs.
  // Published versions retain the existing parallel-version path.
  if (!latest) await materialiseDraft(tx, access.businessId, created.id, access.userId);

  return {
    period: {
      ...created,
      createdAt: created.createdAt.toISOString(),
    },
  };
}

/**
 * Copies every shift of `sourceId` into `targetId` under new ids, each with its
 * location, role, time, override flag and note, its assignment and — while it
 * is open — the last run's unfilled reasons (§3.1 "Next version").
 *
 * One statement, the pattern of `copyPublishedOverrides`: MATERIALIZED so each
 * copy's id is generated once and every insert below agrees on it, and
 * `period_id`/`time_range` passed to the assignment because its denormalising
 * trigger cannot see a shift written by a sibling CTE of the same statement.
 */
async function copyShifts(tx: Tx, businessId: string, sourceId: string, targetId: string): Promise<void> {
  // An erased holder is not copied onto a shift still to come (ADR 0027), nor
  // one who has left by its start (ADR 0061): it arrives open, with no reasons,
  // since no run looked at it. The caller locked the holders first, so an
  // erasure or a departure is either committed and seen here or waits.
  await tx.execute(sql`
    with src as materialized (
      select
        gen_random_uuid() as new_id,
        s.id as old_id,
        s.location_id,
        s.role_id,
        s.time_range,
        s.is_manual_override,
        s.note,
        s.lineage_id, -- the same shift's history carries on
        s.break_minutes,
        case when (e.erased_at is null and not ${leftBy('e', sql`lower(s.time_range)`)}) or lower(s.time_range) <= now() then a.employee_id end as employee_id,
        a.reminded_at,
        a.employee_id is null as was_open
      from scheduling.shift s
      left join scheduling.shift_assignment a
        on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e
        on e.id = a.employee_id and e.business_id = a.business_id
      where s.period_id = ${sourceId} and s.business_id = ${businessId}
    ),
    copied as (
      insert into scheduling.shift
        (id, business_id, period_id, location_id, role_id, time_range, is_manual_override, note, lineage_id, break_minutes)
      select new_id, ${businessId}, ${targetId}, location_id, role_id, time_range, is_manual_override, note, lineage_id, break_minutes
      from src
      returning id
    ),
    assigned as (
      insert into scheduling.shift_assignment (business_id, shift_id, employee_id, period_id, time_range, reminded_at)
      select ${businessId}, new_id, employee_id, ${targetId}, time_range, reminded_at
      from src where employee_id is not null
      returning id
    )
    insert into scheduling.unfilled_shift
      (business_id, shift_id, eligibility, availability, minor, daily_rest, weekly_rest, night_work, max_hours)
    select ${businessId}, src.new_id, u.eligibility, u.availability, u.minor, u.daily_rest, u.weekly_rest, u.night_work, u.max_hours
    from src
    join scheduling.unfilled_shift u on u.shift_id = src.old_id and u.business_id = ${businessId}
    where src.was_open
  `);
}

/**
 * The shift of `targetId` in the same slot — location, role, exact time — as
 * `shiftId` of `sourceId`. Ids do not survive a version, the slot does. The
 * review diff's slot also includes the planned break; this one deliberately
 * does not, so a shift whose only change is its break keeps its pending
 * request (a break does not change who works). Where a slot holds several, the one with
 * the same holder (or open, when the source was open) wins, then the lowest id.
 */
async function matchingShift(
  tx: Tx, businessId: string, sourceId: string, shiftId: string, targetId: string,
): Promise<string | null> {
  const { rows } = await tx.execute(sql`
    select d.id
    from scheduling.shift s
    left join scheduling.shift_assignment sa on sa.shift_id = s.id and sa.business_id = s.business_id
    join scheduling.shift d
      on d.period_id = ${targetId} and d.business_id = s.business_id
      and d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range
    left join scheduling.shift_assignment da on da.shift_id = d.id and da.business_id = d.business_id
    where s.id = ${shiftId} and s.period_id = ${sourceId} and s.business_id = ${businessId}
    -- Then an open counterpart: an erased holder is not copied onto a shift
    -- that has not started (ADR 0027), so that gap lands on the opening.
    order by (da.employee_id is not distinct from sa.employee_id) desc, (da.employee_id is null) desc, d.id
    limit 1
  `);
  return rows[0] ? String(rows[0].id) : null;
}

/**
 * "Create next version" on a published period (§3.1 "Next version"). Inserts
 * one draft row, version + 1 and linked back, for the same location and dates,
 * holding a copy of the published shifts and assignments — a change starts
 * from the schedule people were told, not from a new rota. Nothing here writes
 * to the published row or its shifts.
 *
 * A newer version that is still in flight is returned instead of refused, so a
 * second click or a second owner lands on the one parallel draft there can be.
 * A newer version left `idle` by the earlier behaviour gets the copy then; the
 * status update is the claim, so only one caller ever copies into it.
 *
 * `shiftId`, when given, is a shift of the published version (Today's Fill →);
 * the answer names its counterpart in the next version, or null.
 */
export async function createNextVersion(
  request: OwnerRequest,
  periodId: string,
  shiftId?: string,
): Promise<{ period: PeriodSummary; shiftId: string | null } | { error: PeriodError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  if (shiftId !== undefined && !uuidPattern.test(shiftId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, (tx) => createNextVersionIn(tx, access, periodId, shiftId));
}

/** `createNextVersion` inside a caller's transaction, for the same reason as `createPeriodIn`. */
export async function createNextVersionIn(
  tx: Tx,
  access: TenantStaffAccess,
  periodId: string,
  shiftId?: string,
): Promise<{ period: PeriodSummary; shiftId: string | null } | { error: PeriodError }> {
  const [source] = await tx
    .select(columns)
    .from(schedulePeriod)
    .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)));
  if (!source) return { error: 'not_found' as PeriodError };
  if (!inLocationScope(access, source.locationId)) return { error: 'forbidden' as PeriodError };
  if (source.status !== 'published') return { error: 'not_published' as PeriodError };

  // The people the copy may carry, held until commit (ADR 0027), as the
  // generator holds its pool: an erasure in flight is waited for and then
  // seen by the copy, and one that starts later waits and then drops them
  // from this draft. Before any period write and in id order, as erasure
  // and the retention sweep take them, so none of them can deadlock.
  await tx.execute(sql`
    select e.id from public.employee e
    where e.business_id = ${access.businessId} and e.erased_at is null
      and e.id in (
        select a.employee_id from scheduling.shift_assignment a
        where a.period_id = ${source.id} and a.business_id = ${access.businessId}
      )
    order by e.id
    for share
  `);

  // Lock the venue after the employee pool, then recheck the published source:
  // a day reset or publication may have committed while this copy waited.
  if (!await lockStaffingLocation(tx, access.businessId, source.locationId)) return { error: 'not_found' as PeriodError };
  const [stillPublished] = await tx.select({ status: schedulePeriod.status }).from(schedulePeriod)
    .where(and(eq(schedulePeriod.id, source.id), eq(schedulePeriod.businessId, access.businessId)));
  if (stillPublished?.status !== 'published') return { error: 'not_published' as PeriodError };

  const sameRange = and(
    eq(schedulePeriod.businessId, access.businessId),
    eq(schedulePeriod.locationId, source.locationId),
    eq(schedulePeriod.startDate, source.startDate),
    eq(schedulePeriod.endDate, source.endDate),
  );
  const latest = () => tx
    .select(columns)
    .from(schedulePeriod)
    .where(sameRange)
    .orderBy(desc(schedulePeriod.version))
    .limit(1);

  const [newest] = await latest();
  let next = newest.id === source.id ? undefined : newest;
  if (!next) {
    [next] = await tx
      .insert(schedulePeriod)
      .values({
        businessId: access.businessId,
        locationId: source.locationId,
        startDate: source.startDate,
        endDate: source.endDate,
        status: 'draft',
        version: source.version + 1,
        previousVersionId: source.id,
      })
      .onConflictDoNothing({
        target: [
          schedulePeriod.businessId,
          schedulePeriod.locationId,
          schedulePeriod.startDate,
          schedulePeriod.endDate,
          schedulePeriod.version,
        ],
      })
      .returning(columns);
    if (next) await copyShifts(tx, access.businessId, source.id, next.id);
    // Lost the race to a concurrent click: the winner's row is the answer.
    else [next] = await latest();
  } else if (next.status === 'idle' && next.previousVersionId === source.id) {
    const [claimed] = await tx
      .update(schedulePeriod)
      .set({ status: 'draft' })
      .where(and(
        eq(schedulePeriod.id, next.id),
        eq(schedulePeriod.businessId, access.businessId),
        eq(schedulePeriod.status, 'idle'),
      ))
      .returning(columns);
    if (claimed) {
      await copyShifts(tx, access.businessId, source.id, claimed.id);
      next = claimed;
    }
  }

  const matched = shiftId === undefined
    ? null
    : await matchingShift(tx, access.businessId, source.id, shiftId, next.id);
  return { period: { ...next, createdAt: next.createdAt.toISOString() }, shiftId: matched };
}

/**
 * Deletes a period nobody has published: idle, or a draft. A published schedule
 * is never modified in place (§3.1 step 4), and that includes taking it away,
 * so `published` and `superseded` are refused; `generating` is refused because
 * the generator holds the row. Its shifts, their assignments and the sync job
 * go with it through the schema's `on delete cascade` — nothing is orphaned.
 * A draft is never anybody's `previous_version_id`, so no chain is broken.
 */
export async function deletePeriod(
  request: OwnerRequest,
  periodId: string,
): Promise<{ ok: true } | { error: PeriodError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const [period] = await tx
      .select({ locationId: schedulePeriod.locationId, status: schedulePeriod.status })
      .from(schedulePeriod)
      .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)));
    if (!period) return { error: 'not_found' as PeriodError };
    if (!inLocationScope(access, period.locationId)) return { error: 'forbidden' as PeriodError };
    if (period.status !== 'idle' && period.status !== 'draft') return { error: 'not_deletable' as PeriodError };

    // Read before the cascade takes them; recorded only once the delete holds.
    const discarded = await shiftStates(tx, access.businessId, { periodIds: [periodId] });
    const [deleted] = await tx
      .delete(schedulePeriod)
      .where(and(
        eq(schedulePeriod.id, periodId),
        eq(schedulePeriod.businessId, access.businessId),
        // Re-checked in the delete itself: a generate that claimed the row
        // between the read and here must keep it.
        inArray(schedulePeriod.status, ['idle', 'draft']),
      ))
      .returning({ id: schedulePeriod.id });
    if (deleted) await recordShiftStates(tx, access.businessId, access.userId, discarded, 'discard');
    return deleted ? { ok: true as const } : { error: 'not_deletable' as PeriodError };
  });
}

export async function listPeriods(
  request: OwnerRequest,
): Promise<{ periods: PeriodSummary[] } | { error: PeriodError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  // Every Schedule read starts here, so a crashed run's claim never outlives the next one.
  const periods = await withTenantContext(access.businessId, async (tx) => {
    await releaseDeadClaims(tx, access.businessId);
    return tx
      .select(columns)
      .from(schedulePeriod)
      .where(and(
        eq(schedulePeriod.businessId, access.businessId),
        locationScope(access, schedulePeriod.locationId),
      ))
      .orderBy(desc(schedulePeriod.createdAt), desc(schedulePeriod.id));
  });

  return {
    periods: periods.map((p) => ({
      ...p,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}

export async function getPeriod(
  request: OwnerRequest,
  periodId: string,
): Promise<{ period: PeriodSummary } | { error: PeriodError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };

  const [period] = await withTenantContext(access.businessId, async (tx) => {
    await releaseDeadClaims(tx, access.businessId);
    return tx
      .select(columns)
      .from(schedulePeriod)
      .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)));
  });

  if (!period) return { error: 'not_found' };
  if (!inLocationScope(access, period.locationId)) return { error: 'forbidden' };
  return {
    period: {
      ...period,
      createdAt: period.createdAt.toISOString(),
    },
  };
}

/**
 * The location a period belongs to, for an operation that must check the
 * caller's scope before acting but keeps its own word for a period that is not
 * there — `null` says only that this tenant has no such period.
 */
export async function periodLocation(
  access: TenantStaffAccess,
  periodId: string,
): Promise<string | null> {
  const [period] = await withTenantContext(access.businessId, (tx) =>
    tx
      .select({ locationId: schedulePeriod.locationId })
      .from(schedulePeriod)
      .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId))),
  );
  return period?.locationId ?? null;
}

/**
 * Shifts of a draft or published period that have not started. Changing
 * `business.time_zone` keeps their stored instants, so these are the ones whose
 * wall-clock time would move (ADR 0033); the admin form warns with this count.
 */
export async function upcomingShiftCount(tx: Tx, businessId: string): Promise<number> {
  const { rows } = await tx.execute(sql`
    select count(*)::int as n
    from scheduling.shift s
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    where s.business_id = ${businessId}
      and p.status in ('draft', 'published')
      and lower(s.time_range) > now()
  `);
  return Number(rows[0].n);
}
