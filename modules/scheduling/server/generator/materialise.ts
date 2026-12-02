import { sql } from 'drizzle-orm';
import { leftBy } from '@/lib/people/left';
import { PeriodNotFoundError, type TenantTx } from './load';
import { ruleBreak } from '../shift-break';
import { recordShiftsWhere } from '../shift-changes';
import { dayNeeds } from '../calendar-demand';

/**
 * Turns configuration into the draft's shift rows
 * (the project documentation §3.1 step 2).
 *
 * Runs inside the caller's tenant transaction, after the concurrency claim and
 * before `loadSnapshot`, so the snapshot the generator sees is the one this
 * wrote. Two callers can never materialise the same period at once: the claim in
 * `run.ts` is what serialises them, and a failure anywhere in the run rolls the
 * whole rebuild back with it.
 *
 * Three steps, in this order:
 *
 * 1. Every non-override shift of the period is deleted. Demand is configuration
 *    (§3.2 "Staffing targets"), so a regeneration must reflect the current
 *    targets — a headcount the owner lowered, or a target they removed, has to
 *    take its shifts with it. Assignments and unfilled reasons cascade.
 * 2. Manual-override shifts of the previous published version, with the
 *    employee each carried, are copied in and locked (§3.1 step 2).
 * 3. Staffing targets × the period's dates become the remaining shifts.
 *
 * Steps 1 and 2 are why `is_manual_override` is load-bearing here: §3.2 says the
 * generator never overwrites an override, so the rebuild has to leave every
 * override — copied, or added on the draft by hand — exactly where it is.
 *
 * Each shift it removes or adds is recorded as `userId`'s change,
 * one statement per step however large the period.
 */
export async function materialiseDraft(
  tx: TenantTx,
  businessId: string,
  periodId: string,
  userId: string | null,
): Promise<void> {
  const meta = await tx.execute(sql`
    select p.location_id, b.time_zone
    from scheduling.schedule_period p
    join public.business b on b.id = p.business_id
    where p.id = ${periodId} and p.business_id = ${businessId}
  `);
  if (meta.rows.length === 0) throw new PeriodNotFoundError(periodId);
  const locationId = String(meta.rows[0].location_id);
  // Staffing target times are local wall clock, so the zone that turns them
  // into instants is the tenant's (`business.time_zone`) — the same one
  // `load.ts` reads.
  const timeZone = String(meta.rows[0].time_zone);

  // Everything else in the period afterwards is new: steps 1 and 2 only touch shifts that are not these.
  const { rows: kept } = await tx.execute(sql`
    select id from scheduling.shift
    where period_id = ${periodId} and business_id = ${businessId} and is_manual_override
  `);
  await recordShiftsWhere(tx, businessId, userId, 'remove', sql`s.period_id = ${periodId} and not s.is_manual_override`);
  await tx.execute(sql`
    delete from scheduling.shift
    where period_id = ${periodId}
      and business_id = ${businessId}
      and is_manual_override = false
  `);

  await copyPublishedOverrides(tx, businessId, periodId);
  await insertDemand(tx, businessId, periodId, locationId, timeZone);
  await recordShiftsWhere(tx, businessId, userId, 'create', sql`
    s.period_id = ${periodId} and not (s.id = any(${sql.param(kept.map((row) => String(row.id)))}::uuid[]))`);
}

/**
 * Copies the manual-override shifts of the published versions this draft
 * supersedes, each with the employee it was assigned to and its note (§3.1 step 2).
 *
 * Only when the draft holds no override of its own, which is what keeps a
 * regeneration from stacking a second copy of every override on each run. It
 * also means an override a manager deleted from the draft stays deleted, as long
 * as any other override remains — the draft's own overrides are the record of
 * what the manager decided, and this never overrules them.
 *
 * The version chain is walked because v3 supersedes v2 which supersedes v1, but
 * only the nearest published link of it is copied: a draft ancestor is a draft
 * that was abandoned, not a schedule anybody worked, and an older published one
 * has already handed its overrides to the newer through this same copy. Taking
 * every published link instead would give the draft one copy of the same
 * override per published ancestor — the same person booked twice at the same
 * hour, on rows the generator is forbidden to reassign.
 */
async function copyPublishedOverrides(
  tx: TenantTx,
  businessId: string,
  periodId: string,
): Promise<void> {
  await tx.execute(sql`
    with recursive chain as (
      select p.previous_version_id as id
      from scheduling.schedule_period p
      where p.id = ${periodId} and p.business_id = ${businessId}
      union
      select p.previous_version_id
      from scheduling.schedule_period p
      join chain c on c.id = p.id
      where p.business_id = ${businessId}
    ),
    -- The nearest published ancestor, and only it. createPeriod writes
    -- version = prior.version + 1 along this chain, so the highest version of
    -- its published links is the closest one.
    source as (
      select p.id
      from scheduling.schedule_period p
      join chain c on c.id = p.id
      where p.business_id = ${businessId} and p.status = 'published'
      order by p.version desc
      limit 1
    ),
    -- MATERIALIZED, and keyed by the source shift, so the id each copy gets is
    -- generated once and both inserts below agree on it. Inlined, the volatile
    -- gen_random_uuid would run again for the assignments and attach them to
    -- shifts that were never created.
    -- An erased holder is not copied onto a shift still to come (ADR 0027),
    -- nor one who has left by its start (ADR 0061): the override arrives open.
    -- The run locked the pool before this, so an erasure or a departure is
    -- either committed and seen here or waits for the run.
    src as materialized (
      select
        gen_random_uuid() as new_id,
        s.location_id,
        s.role_id,
        s.time_range,
        s.note,
        -- The same shift in the next version, so its change history carries on.
        s.lineage_id,
        s.break_minutes,
        case when (e.erased_at is null and not ${leftBy('e', sql`lower(s.time_range)`)}) or lower(s.time_range) <= now() then a.employee_id end as employee_id
      from scheduling.shift s
      join scheduling.schedule_period p
        on p.id = s.period_id and p.business_id = s.business_id
      left join scheduling.shift_assignment a
        on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e
        on e.id = a.employee_id and e.business_id = a.business_id
      where s.business_id = ${businessId}
        and s.is_manual_override
        and p.id = (select id from source)
        and not exists (
          select 1 from scheduling.shift d
          where d.period_id = ${periodId}
            and d.business_id = ${businessId}
            and d.is_manual_override
        )
    ),
    -- A data-modifying CTE runs exactly once whether or not it is referenced,
    -- and the assignments below see the rows it writes: foreign keys are checked
    -- at the end of the statement, not as each row lands.
    copied as (
      insert into scheduling.shift
        (id, business_id, period_id, location_id, role_id, time_range, is_manual_override, note, lineage_id, break_minutes)
      select new_id, ${businessId}, ${periodId}, location_id, role_id, time_range, true, note, lineage_id, break_minutes
      from src
      returning id
    )
    insert into scheduling.shift_assignment (business_id, shift_id, employee_id, period_id, time_range)
    select ${businessId}, new_id, employee_id, ${periodId}, time_range from src where employee_id is not null
  `);
}

/**
 * Staffing targets × the period's dates (§3.2 "Staffing targets").
 *
 * A target applies to a date when its weekday matches and the date falls inside
 * its effective window; an open end of that window is unbounded, so a target
 * with only `effective_from` set runs from that date on rather than silently
 * matching nothing. Targets are summed per slot rather than taken one at a time:
 * `saveStaffingTarget` already refuses two targets that overlap in both time and
 * dates, and where a row got in another way doubled demand is the honest reading.
 *
 * Overrides at the same slot count against the target. A locked override is a
 * real shift at that hour, so a target of two with one override needs one more
 * shift, not two — otherwise every regeneration of a period whose published
 * version carried an override would invent a shift nobody can fill and review
 * would show an unfilled slot the owner never asked for.
 */
async function insertDemand(
  tx: TenantTx,
  businessId: string,
  periodId: string,
  locationId: string,
  timeZone: string,
): Promise<void> {
  await tx.execute(sql`
    with days as (
      select p.id as period_id, p.location_id, d::date as day
      from scheduling.schedule_period p
      cross join lateral generate_series(
        p.start_date::timestamp, p.end_date::timestamp, interval '1 day'
      ) d
      where p.id = ${periodId} and p.business_id = ${businessId}
    ),
    ${dayNeeds(businessId)},
    demand as (
      select
        t.role_id,
        tstzrange(
          (t.day + t.start_time)::timestamp at time zone ${timeZone},
          (t.day + t.end_time)::timestamp at time zone ${timeZone},
          '[)'
        ) as time_range,
        t.headcount
      from effective_needs t
    ),
    locked as (
      select role_id, time_range, count(*)::int as n
      from scheduling.shift
      where period_id = ${periodId}
        and business_id = ${businessId}
        and is_manual_override
      group by 1, 2
    )
    insert into scheduling.shift
      (business_id, period_id, location_id, role_id, time_range, is_manual_override, break_minutes)
    select ${businessId}, ${periodId}, ${locationId}, d.role_id, d.time_range, false, ${ruleBreak(businessId, sql`d.time_range`)}
    from demand d
    left join locked l on l.role_id = d.role_id and l.time_range = d.time_range
    cross join generate_series(1, greatest(d.headcount - coalesce(l.n, 0), 0))
  `);
}
