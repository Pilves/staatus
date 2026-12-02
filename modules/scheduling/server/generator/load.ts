import { sql, type SQL } from 'drizzle-orm';
import { schedulingAccountingDates } from '@/lib/people/accounting-period';
import { leftAt } from '@/lib/people/left';
import { AVERAGE_MONTH_WEEKS, hoursBasisOf, perWeek } from '@/lib/people/hours-basis';
import { getJurisdictionRules } from '../../rules/jurisdiction';
import type { ExceptionRow, TemplateRow } from '../../rules/availability';
import { HISTORY_WEEKS, parsePreference, type HistoryPattern } from '../../rules/preference';
import { localParts } from '../../rules/zoned';
import type { EmployeeRow, ShiftRow, Snapshot, WorkedInterval } from './types';

/**
 * Minimal structural view of a Drizzle transaction. `load` never opens one: the
 * caller owns `withTenantContext`, so every statement here runs inside the
 * tenant transaction and RLS is the backstop (AGENTS.md "Multi-tenancy / RLS").
 */
export type TenantTx = {
  execute(query: SQL): Promise<{ rows: Record<string, unknown>[] }>;
};

const num = (v: unknown): number => Number(v);
/**
 * Drizzle's raw `execute` hands back Postgres' text form for timestamps rather
 * than parsing it, and `new Date('2026-06-01 08:00:00+03')` is not a format the
 * language guarantees. Every instant below is therefore selected as an epoch and
 * converted here, which is exact and carries no zone ambiguity.
 */
const toDate = (v: unknown): Date => new Date(Number(v) * 1000);
const nullableNum = (v: unknown): number | null => (v === null ? null : Number(v));
const ids = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);

export class PeriodNotFoundError extends Error {}

/**
 * The location's month or custom-week window, which ends at the period's
 * end date, does not reach back to its start date (§3.3 "Working hours"). Every
 * shift before the window start would then be invisible to the hours filter and
 * silently uncapped, so the run refuses instead of generating a schedule that
 * looks compliant and is not. Widening the window here would invent a cap the
 * owner never configured; the fix is the location's setting or a shorter period.
 */
export class AccountingWindowTooShortError extends Error {}

/**
 * Narrows one of the reads below to one person. Without a person it renders
 * nothing, so the generator, which reads everyone, runs the same statement text.
 */
const onePerson = (employeeId: string | undefined, column: SQL) =>
  employeeId === undefined ? sql.empty() : sql` and ${column} = ${employeeId}`;

/**
 * Everyone's availability between two instants, or one person's, by employee id.
 * `load_start` and `load_end` are `::timestamptz` input, in any form Postgres
 * reads. `listOpenShifts` previews a claim with this for one person, so the
 * preview and `isHardAvailable` read the same rows as the claim's snapshot.
 */
export async function readAvailability(
  tx: TenantTx,
  businessId: string,
  timeZone: string,
  load_start: unknown,
  load_end: unknown,
  employeeId?: string,
): Promise<{ templatesBy: Map<string, TemplateRow[]>; exceptionsBy: Map<string, ExceptionRow[]> }> {
  const templateRows = await tx.execute(sql`
    select
      employee_id,
      weekday,
      (extract(epoch from start_time) / 60)::int as start_minutes,
      (extract(epoch from end_time) / 60)::int as end_minutes,
      kind
    from scheduling.availability_template
    where business_id = ${businessId}${onePerson(employeeId, sql`employee_id`)}
  `);

  const exceptionRows = await tx.execute(sql`
    select
      employee_id,
      exception_date::text as date,
      is_available,
      (extract(epoch from start_time) / 60)::int as start_minutes,
      (extract(epoch from end_time) / 60)::int as end_minutes,
      kind
    from scheduling.availability_exception
    where business_id = ${businessId}${onePerson(employeeId, sql`employee_id`)}
      and exception_date between (${load_start}::timestamptz at time zone ${timeZone})::date
      and (${load_end}::timestamptz at time zone ${timeZone})::date
  `);

  // Approved leave is hard unavailability (§3.3). Approval is supposed to
  // create the exception row, so a date that already has one is skipped; a date
  // without one is expanded here rather than trusted to have been linked.
  //
  // The exclusion is per date, not per request: a five-day leave with a linked
  // exception on one day still needs the other four expanded. Matching on the
  // request alone silently left those four days available.
  const leaveRows = await tx.execute(sql`
    select
      lr.employee_id,
      d::date::text as date,
      (extract(epoch from lr.start_time) / 60)::int as start_minutes,
      (extract(epoch from lr.end_time) / 60)::int as end_minutes
    from scheduling.leave_request lr
    cross join lateral generate_series(
      lr.start_date::timestamp, lr.end_date::timestamp, interval '1 day'
    ) d
    where lr.status = 'approved'
      and lr.business_id = ${businessId}${onePerson(employeeId, sql`lr.employee_id`)}
      and lr.end_date >= (${load_start}::timestamptz at time zone ${timeZone})::date
      and lr.start_date <= (${load_end}::timestamptz at time zone ${timeZone})::date
      and not exists (
        select 1 from scheduling.availability_exception ae
        where ae.leave_request_id = lr.id
          and ae.business_id = lr.business_id
          and ae.exception_date = d::date
      )
  `);

  const weekdayRows = await tx.execute(sql`select employee_id, weekday, choice from scheduling.weekday_preference where business_id = ${businessId}${onePerson(employeeId, sql`employee_id`)}`);
  const cannotRows = await tx.execute(sql`
    select w.employee_id, d::date::text as date
    from scheduling.weekday_preference w
    cross join generate_series((${load_start}::timestamptz at time zone ${timeZone})::date::timestamp,
      (${load_end}::timestamptz at time zone ${timeZone})::date::timestamp, interval '1 day') d
    where w.business_id = ${businessId}${onePerson(employeeId, sql`w.employee_id`)} and w.choice = 'cannot' and extract(isodow from d) = w.weekday
  `);

  const templatesBy = new Map<string, TemplateRow[]>();
  for (const r of templateRows.rows) {
    const key = String(r.employee_id);
    const list = templatesBy.get(key) ?? [];
    list.push({
      weekday: num(r.weekday),
      startMinutes: num(r.start_minutes),
      endMinutes: num(r.end_minutes),
      kind: r.kind === 'soft' ? 'soft' : 'hard',
    });
    templatesBy.set(key, list);
  }

  for (const r of weekdayRows.rows) {
    if (r.choice !== 'want') continue;
    const key = String(r.employee_id), list = templatesBy.get(key) ?? [];
    list.push({ weekday: num(r.weekday), startMinutes: 0, endMinutes: 1440, kind: 'soft' });
    templatesBy.set(key, list);
  }

  const exceptionsBy = new Map<string, ExceptionRow[]>();
  const pushException = (employeeId: string, row: ExceptionRow) => {
    const list = exceptionsBy.get(employeeId) ?? [];
    list.push(row);
    exceptionsBy.set(employeeId, list);
  };
  for (const r of cannotRows.rows) pushException(String(r.employee_id), { date: String(r.date), isAvailable: false, startMinutes: null, endMinutes: null, kind: 'hard' });
  for (const r of exceptionRows.rows) {
    pushException(String(r.employee_id), {
      date: String(r.date),
      isAvailable: Boolean(r.is_available),
      startMinutes: nullableNum(r.start_minutes),
      endMinutes: nullableNum(r.end_minutes),
      kind: r.kind === 'soft' ? 'soft' : 'hard',
    });
  }
  for (const r of leaveRows.rows) {
    pushException(String(r.employee_id), {
      date: String(r.date),
      isAvailable: false,
      startMinutes: nullableNum(r.start_minutes),
      endMinutes: nullableNum(r.end_minutes),
      kind: 'hard',
    });
  }

  return { templatesBy, exceptionsBy };
}

/**
 * What people already work around a period: the assignments `Snapshot.worked`
 * holds. A statement, not a read, so it can run once for many periods: `periodId`
 * is a SQL expression, a bound id for the generator or an outer query's column
 * for the open-shift list. `load_start` and `load_end` take either too.
 */
export function workedStatement(
  businessId: string,
  periodId: SQL,
  load_start: unknown,
  load_end: unknown,
  employeeId?: string,
): SQL {
  // The published versions this draft replaces are excluded. A regeneration is
  // a parallel version of the same dates (§3.1 "Regeneration"), so counting the
  // version it supersedes puts a second copy of every shift on the same people
  // at the same hours: daily rest then rejects every candidate and the whole
  // draft comes back unfilled. The chain is walked because v3 supersedes v2
  // which supersedes v1, and all of them cover these dates.
  return sql`
    with recursive superseded as (
      select p.previous_version_id as id
      from scheduling.schedule_period p
      where p.id = ${periodId} and p.business_id = ${businessId}
      union
      select p.previous_version_id
      from scheduling.schedule_period p
      join superseded s on s.id = p.id
      where p.business_id = ${businessId}
    ), subject as (
      select p.location_id, p.start_date, p.end_date
      from scheduling.schedule_period p
      where p.id = ${periodId} and p.business_id = ${businessId}
    )
    select
      a.employee_id,
      s.id as shift_id,
      s.location_id,
      s.break_minutes,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at
    from scheduling.shift_assignment a
    join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    where a.business_id = ${businessId}${onePerson(employeeId, sql`a.employee_id`)}
      and s.time_range && tstzrange(${load_start}::timestamptz, ${load_end}::timestamptz, '[)')
      and not exists (select 1 from superseded x where x.id = p.id)
      and (
        (p.id = ${periodId} and (p.status = 'published' or s.is_manual_override))
        or (
          p.id <> ${periodId}
          and p.status in ('draft', 'published')
          -- Never another version of this period's own dates: a published
          -- period stays published while its next draft is in flight, and that
          -- draft copies the same shifts, so both would count the same work.
          and not exists (
            select 1 from subject x
            where x.location_id = p.location_id
              and x.start_date = p.start_date and x.end_date = p.end_date
          )
          -- The current version of those dates: no newer draft or published
          -- version of the same location and range replaces it.
          and not exists (
            select 1 from scheduling.schedule_period q
            where q.business_id = p.business_id and q.location_id = p.location_id
              and q.start_date = p.start_date and q.end_date = p.end_date
              and q.status in ('draft', 'published') and q.version > p.version
          )
        )
      )
    order by lower(s.time_range), s.id
  `;
}

/**
 * Loads everything the pure core needs for one draft period (§3.4).
 *
 * The hours window is the location's month or custom-week setting ending at the
 * draft's end date, and existing assignments are read across the **current
 * version** of every other `schedule_period` in it — its newest draft or
 * published version, as the calendar shows it (ADR 0050). The
 * continuous calendar plans day by day, one period per day, so a neighbouring
 * day's draft is part of the plan, not a competing version, and must count.
 * This period's own shifts are always kept: its manual overrides when it is a
 * draft, because a run replaces the rest, and all of them when it is published,
 * because the swap queue and the compliance report read a published period.
 * No other version of this period's own dates counts beside it, so a published
 * period and the next draft that copies it never double-count a person's hours,
 * and the published versions this period supersedes are excluded too.
 *
 * Rest checks need context outside that window, so rows are read over the
 * window widened by seven days at each end, using `tstzrange` overlap in SQL.
 */
export async function loadSnapshot(
  tx: TenantTx,
  businessId: string,
  periodId: string,
): Promise<Snapshot> {
  const meta = await tx.execute(sql`
    select
      p.location_id,
      p.start_date,
      p.end_date,
      l.accounting_period_weeks,
      b.jurisdiction,
      b.time_zone,
      b.hours_basis
    from scheduling.schedule_period p
    join public.location l
      on l.id = p.location_id and l.business_id = p.business_id
    join public.business b on b.id = p.business_id
    where p.id = ${periodId} and p.business_id = ${businessId}
  `);
  if (meta.rows.length === 0) throw new PeriodNotFoundError(periodId);
  const jurisdiction = String(meta.rows[0].jurisdiction);
  const dates = schedulingAccountingDates(String(meta.rows[0].end_date), nullableNum(meta.rows[0].accounting_period_weeks));
  const accountingPeriodWeeks = dates.weeks;
  // Monthly limits become weekly ones here, once, so every rule keeps judging
  // hours a week (ADR 0045). A calendar-month window is exactly one month, so
  // the limit caps it exactly; a custom-week window spans an average month.
  const hoursBasis = hoursBasisOf(meta.rows[0].hours_basis);
  const monthWeeks = meta.rows[0].accounting_period_weeks === null ? accountingPeriodWeeks : AVERAGE_MONTH_WEEKS;
  const limit = (v: unknown) => perWeek(nullableNum(v), hoursBasis, monthWeeks);
  const rules = getJurisdictionRules(jurisdiction);
  const timeZone = String(meta.rows[0].time_zone);

  // The accounting window is a range of local days in the tenant's zone,
  // so it is built in SQL with `at time zone`, not from JS date arithmetic.
  const window = await tx.execute(sql`
    with w as (
      select
        (${dates.from}::date::timestamp
          at time zone ${timeZone}) as window_start,
        ((${dates.to}::date + 1)::timestamp at time zone ${timeZone}) as window_end
    )
    select
      extract(epoch from w.window_start) as window_start,
      extract(epoch from w.window_end) as window_end,
      w.window_start > (${meta.rows[0].start_date}::date::timestamp at time zone ${timeZone})
        as window_too_short,
      least(
        w.window_start,
        coalesce(
          (select min(lower(time_range)) from scheduling.shift
            where period_id = ${periodId} and business_id = ${businessId}),
          w.window_start
        )
      ) - interval '7 days' as load_start,
      greatest(
        w.window_end,
        coalesce(
          (select max(upper(time_range)) from scheduling.shift
            where period_id = ${periodId} and business_id = ${businessId}),
          w.window_end
        )
      ) + interval '7 days' as load_end
    from w
  `);
  if (window.rows[0].window_too_short === true) {
    throw new AccountingWindowTooShortError(periodId);
  }
  // `load_start` and `load_end` are only ever fed back into SQL as
  // `::timestamptz`, so they stay in Postgres' own text form.
  const { window_start, window_end } = window.rows[0];
  let { load_start, load_end } = window.rows[0];
  // Approvals are calendar months even for weekly drafts. Load their entire
  // worked month so neither another venue nor a later published week is lost.
  const allowanceRows = await tx.execute(sql`
    select employee_id, max_hours,
      extract(epoch from (month::timestamp at time zone ${timeZone})) as starts_at,
      extract(epoch from ((month + interval '1 month')::timestamp at time zone ${timeZone})) as ends_at
    from scheduling.employee_hours_allowance
    where business_id = ${businessId} and revoked_at is null
      and month < (${dates.to}::date + 1)
      and month + interval '1 month' > ${dates.from}::date
  `);
  const allowancesBy = new Map<string, import('../../rules/max-hours').HoursAllowance[]>();
  for (const row of allowanceRows.rows) {
    const allowance = { start: toDate(row.starts_at), end: toDate(row.ends_at), maxHours: num(row.max_hours) };
    const id = String(row.employee_id);
    allowancesBy.set(id, [...(allowancesBy.get(id) ?? []), allowance]);
    if (allowance.start < new Date(String(load_start))) load_start = allowance.start.toISOString();
    if (allowance.end > new Date(String(load_end))) load_end = allowance.end.toISOString();
  }

  const shiftRows = await tx.execute(sql`
    select
      s.id,
      s.location_id,
      s.role_id,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at,
      s.is_manual_override,
      s.break_minutes,
      a.employee_id
    from scheduling.shift s
    left join scheduling.shift_assignment a
      on a.shift_id = s.id and a.business_id = s.business_id
    where s.period_id = ${periodId}
      and s.business_id = ${businessId}
    order by lower(s.time_range), s.id
  `);
  const shifts: ShiftRow[] = shiftRows.rows.map((r) => ({
    id: String(r.id),
    locationId: String(r.location_id),
    roleId: String(r.role_id),
    start: toDate(r.starts_at),
    end: toDate(r.ends_at),
    isManualOverride: Boolean(r.is_manual_override),
    assignedEmployeeId: r.employee_id === null ? null : String(r.employee_id),
    breakMinutes: Number(r.break_minutes),
  }));

  // Every non-erased employee of the tenant; `isEligible` decides location and
  // role, so an unfilled shift can report "nobody is eligible" instead of
  // hiding it. An erased person (§2.5) is no longer a candidate — their
  // `employee_location`/`employee_role` links are already gone, but excluding
  // them here keeps a "[deleted]" row out of the snapshot entirely. Someone
  // who has left stays in it, with the instant they left: the shifts before
  // it are still theirs to work (ADR 0061).
  const employeeRows = await tx.execute(sql`
    select
      e.id,
      e.is_minor,
      e.compulsory_education,
      e.date_of_birth,
      e.max_weekly_hours,
      e.min_weekly_hours,
      e.desired_weekly_hours,
      e.summed_working_time,
      e.scheduling_preference,
      extract(epoch from ${leftAt('e')}) as left_at,
      coalesce(
        array_agg(distinct el.location_id) filter (where el.location_id is not null),
        '{}'
      ) as location_ids,
      coalesce(
        array_agg(distinct er.role_id) filter (where er.role_id is not null),
        '{}'
      ) as role_ids
    from public.employee e
    left join public.employee_location el
      on el.employee_id = e.id and el.business_id = e.business_id
    left join public.employee_role er
      on er.employee_id = e.id and er.business_id = e.business_id
    where e.business_id = ${businessId} and e.erased_at is null
    group by e.id
    order by e.id
  `);

  const { templatesBy, exceptionsBy } = await readAvailability(tx, businessId, timeZone, load_start, load_end);

  const employees: EmployeeRow[] = employeeRows.rows.map((r) => {
    const id = String(r.id);
    return {
      id,
      isMinor: Boolean(r.is_minor),
      compulsoryEducation: Boolean(r.compulsory_education),
      dateOfBirth: r.date_of_birth === null ? null : String(r.date_of_birth),
      maxWeeklyHours: limit(r.max_weekly_hours),
      hoursAllowances: allowancesBy.get(id) ?? [],
      minWeeklyHours: limit(r.min_weekly_hours),
      desiredWeeklyHours: limit(r.desired_weekly_hours),
      summedWorkingTime: Boolean(r.summed_working_time),
      locationIds: ids(r.location_ids),
      roleIds: ids(r.role_ids),
      templates: templatesBy.get(id) ?? [],
      exceptions: exceptionsBy.get(id) ?? [],
      schedulingPreference: parsePreference(r.scheduling_preference),
      leftAt: r.left_at === null ? null : toDate(r.left_at),
    };
  });

  const workedRows = await tx.execute(workedStatement(businessId, sql`${periodId}`, load_start, load_end));
  const worked: WorkedInterval[] = workedRows.rows.map((r) => ({
    employeeId: String(r.employee_id),
    shiftId: String(r.shift_id),
    locationId: String(r.location_id),
    start: toDate(r.starts_at),
    end: toDate(r.ends_at),
    breakMinutes: Number(r.break_minutes),
  }));

  // The rhythm each employee actually lived just before this period:
  // the four fields a `stable` or `varied` preference is about, one row per
  // shift so repeats are counted rather than deduplicated.
  //
  // Published and not superseded, exactly like the employee portal's own read:
  // a draft is the owner's working copy and a replaced version is a schedule
  // nobody ever worked, so neither may shape the next one. The window ends at
  // this period's start date, so the run's own shifts can never count as their
  // own history. The start instant is selected as an epoch and turned into a
  // local weekday and time by `localParts` — the same call the core makes on
  // the candidate side, so the two halves of a match cannot disagree about a
  // weekday or a DST boundary.
  const historyRows = await tx.execute(sql`
    select
      a.employee_id,
      s.location_id,
      s.role_id,
      extract(epoch from lower(s.time_range)) as starts_at
    from scheduling.shift_assignment a
    join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
    join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
    where a.business_id = ${businessId}
      and p.status = 'published'
      and s.time_range && tstzrange(
        ((${meta.rows[0].start_date}::date - (${HISTORY_WEEKS}::int * 7))::timestamp
          at time zone ${timeZone}),
        (${meta.rows[0].start_date}::date::timestamp at time zone ${timeZone}),
        '[)'
      )
      and not exists (
        select 1 from scheduling.schedule_period n
        where n.previous_version_id = p.id
          and n.business_id = p.business_id
          and n.status = 'published'
      )
  `);
  const history: HistoryPattern[] = historyRows.rows.map((r) => {
    const local = localParts(toDate(r.starts_at), timeZone);
    return {
      employeeId: String(r.employee_id),
      weekday: local.weekday,
      startMinutes: local.minutes,
      locationId: String(r.location_id),
      roleId: String(r.role_id),
    };
  });

  const pairRows = await tx.execute(sql`
    select r.employee_id, r.other_employee_id, r.kind
    from scheduling.employee_pair_rule r
    join public.employee e on e.id=r.employee_id and e.business_id=r.business_id
    where r.business_id=${businessId} and e.erased_at is null
  `);
  // Retain the preference when a mentor leaves; owners can choose a replacement.
  const activeEmployees = new Set(employees.map((e) => e.id));
  const pairRules = pairRows.rows.filter((r) => r.kind === 'mentor' || activeEmployees.has(String(r.other_employee_id))).map((r) => ({
    employeeId: String(r.employee_id), otherEmployeeId: String(r.other_employee_id), kind: r.kind as 'avoid' | 'mentor',
  }));
  return {
    pairRules,
    rules,
    timeZone,
    accountingPeriodWeeks,
    hoursBasis,
    monthWeeks,
    accountingWindow: { start: toDate(window_start), end: toDate(window_end) },
    shifts,
    employees,
    worked,
    history,
  };
}
