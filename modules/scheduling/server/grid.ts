import { and, asc, eq, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import {
  business,
  employee,
  location,
  role,
  schedulePeriod,
  shift,
  shiftAssignment,
  unfilledShift,
} from '../../../db/schema/index';
import type { UnfilledReasons } from './generator/types';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import { getJurisdictionRules } from '../rules/jurisdiction';
import { localParts } from '../rules/zoned';
import { DAY_MS } from '../../../lib/dates';
import { liveShift } from './swaps';
import { publishedSourceOf } from './cover';

/**
 * The schedule grid's read (the project documentation §4.4).
 *
 * Shifts are absolute instants (`TSTZRANGE`) and the grid is a wall-clock
 * calendar, so every row is placed on the local date it *starts* on, in the
 * tenant's zone (`business.time_zone`) — the same zone `materialise.ts` used to create it
 * and `load.ts` reads the rules in. A shift that runs past midnight stays on the
 * day it began and says so, rather than appearing twice or moving to a day
 * nobody rostered it on.
 *
 * Nothing is filtered out. The scheduling specification (the project documentation §3.1, step 3) makes unfilled shifts the one thing a
 * review may never omit, so the calendar is widened to cover any shift that
 * falls outside the period's own dates instead of dropping it off the edge.
 */

/** The §3.4 filters, in the order review reads them. */
export const unfilledReasonKeys: (keyof UnfilledReasons)[] = [
  'eligibility', 'availability', 'minor', 'dailyRest', 'weeklyRest', 'nightWork', 'maxHours',
];

export type UnfilledReason = { key: keyof UnfilledReasons; count: number };

export type GridShift = {
  id: string;
  /** Stable across published and draft copies; synthetic staffing demand has none. */
  lineageId?: string;
  /** Read-only staffing gap; materialized only when an owner assigns it. */
  staffingDemand?: boolean;
  /** Local date the shift starts on, `YYYY-MM-DD`. */
  date: string;
  /** `HH:mm`, local. */
  startTime: string;
  endTime: string;
  /** The shift ends on a later local date than it starts. */
  endsNextDay: boolean;
  /**
   * The absolute range, epoch ms, half-open. Read-only: it lets the panel sum a
   * person's minutes this period and see a clash before a choice (§3.5 in
   * docs/design/competitor-walkthrough-2026-09.md) without a second read.
   */
  startsAt: number;
  endsAt: number;
  roleId: string;
  roleName: string;
  /** Null only when the shift is open: erasure anonymises a name, never drops it (§2.5). */
  employeeName: string | null;
  employeeId: string | null;
  /** The holder's colour from the owner's palette; absent or null draws the shift as before. */
  employeeColor?: string | null;
  /** Nobody is assigned. The one thing review may not omit (§3.1 step 3). */
  isOpen: boolean;
  /**
   * An open shift no published shift stands behind (`publishedSourceOf`): the
   * draft added it, or nothing was ever published. Ask to cover is not offered for it.
   */
  noPublishedSource?: true;
  /**
   * The shift has not started and its holder has been erased (§2.5). Erasure
   * takes a person off drafts only (ADR 0027), so a published version still
   * names them; read here as open, never as covered, so the manager sees it
   * and fills it through the next version. `isOpen` is true with it.
   */
  needsReassigning?: boolean;
  /** The generator neither created nor may reassign this shift (§3.2). */
  isManualOverride: boolean;
  /** Planned unpaid break in minutes (ADR 0059); absent reads as none. */
  breakMinutes?: number;
  /**
   * The holder has an undecided request to give the shift away:
   * `offered` while an offer to anyone waits for a taker, `pending` for a
   * named swap or an offer a colleague accepted. The shift is still theirs and
   * counts as assigned; absent when there is none.
   */
  swap?: 'offered' | 'pending';
  /** The manager's note for whoever works it; staff reads only, never a colleague's. */
  note?: string | null;
  /**
   * Which §3.4 filters rejected candidates on the last run, and how many each
   * rejected — null for a filled shift, empty when no filter rejected anybody
   * (a manual override the run never considered). Per ADR 0010 a stored row is
   * read only while the shift is still open, so a row left behind by the run
   * never explains an opening a manager has since closed.
   */
  reasons: UnfilledReason[] | null;
};

export type GridDay = {
  date: string;
  /** ISO-8601 weekday, 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** False for the days that only pad the week out to Monday–Sunday. */
  inPeriod: boolean;
  shifts: GridShift[];
};

export type GridWeek = { start: string; days: GridDay[] };

export type ScheduleGridView = {
  locationName: string;
  /**
   * The tenant's zone and daily rest (§3.4 filter 4), for a panel that turns a
   * wall-clock day and time into an instant and names a rest clash up front.
   */
  timeZone: string;
  minDailyRestHours: number;
  weeks: GridWeek[];
  totals: { shifts: number; open: number; overrides: number };
};

export type GridError = OwnerAccessError | 'invalid_id';

const pad = (value: number) => String(value).padStart(2, '0');
export const hhmm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const dayMs = (date: string) => new Date(`${date}T00:00:00Z`).getTime();
const dayAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Monday of the ISO week containing `date`. */
function weekStart(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  const weekday = at.getUTCDay() === 0 ? 7 : at.getUTCDay();
  return dayAt(at.getTime() - (weekday - 1) * DAY_MS);
}

/**
 * One period's shifts, bucketed into Monday–Sunday weeks for the grid.
 *
 * Reads through `withTenantContext` and carries an explicit `business_id`
 * predicate on every table besides, so RLS is the backstop rather than the only
 * thing standing between two tenants (AGENTS.md "Multi-tenancy / RLS").
 */
export async function getScheduleGrid(
  request: OwnerRequest,
  periodId: string,
): Promise<{ grid: ScheduleGridView } | { error: GridError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const [meta] = await tx
      .select({
        startDate: schedulePeriod.startDate,
        endDate: schedulePeriod.endDate,
        locationId: schedulePeriod.locationId,
        locationName: location.name,
        jurisdiction: business.jurisdiction,
        timeZone: business.timeZone,
      })
      .from(schedulePeriod)
      .innerJoin(
        location,
        and(eq(location.id, schedulePeriod.locationId), eq(location.businessId, schedulePeriod.businessId)),
      )
      .innerJoin(business, eq(business.id, schedulePeriod.businessId))
      .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)));
    if (!meta) return { error: 'not_found' as GridError };
    if (!inLocationScope(access, meta.locationId)) return { error: 'forbidden' as GridError };

    const { startDate, endDate, locationName, timeZone } = meta;
    const { minDailyRestHours } = getJurisdictionRules(meta.jurisdiction);

    // `lower`/`upper` are the only part Drizzle has no column for, and a bare
    // `timestamptz` from an `sql` fragment arrives as Postgres' text form rather
    // than a `Date` — `new Date('2026-06-01 08:00:00+03')` is not a format the
    // language guarantees. Selected as epochs instead, which is exact and
    // carries no zone ambiguity (the same reason `load.ts` does it).
    const startsAt = sql<number>`extract(epoch from lower(${shift.timeRange}))`.mapWith(Number);
    const endsAt = sql<number>`extract(epoch from upper(${shift.timeRange}))`.mapWith(Number);

    const rows = await tx
      .select({
        id: shift.id,
        lineageId: shift.lineageId,
        startsAt,
        endsAt,
        isManualOverride: shift.isManualOverride,
        breakMinutes: shift.breakMinutes,
        note: shift.note,
        roleId: shift.roleId,
        roleName: role.name,
        employeeId: shiftAssignment.employeeId,
        firstName: employee.firstName,
        lastName: employee.lastName,
        color: employee.color,
        holderErased: sql<boolean>`${employee.erasedAt} is not null and lower(${shift.timeRange}) > now()`,
        noPublishedSource: sql<boolean>`${publishedSourceOf(shift.id)} is null`,
        // The holder's undecided offer of this slot in the live published
        // version: the shift itself there, its same-slot copy in the next
        // draft, which is where `carryOverRequests` moves the offer on publish.
        // A claim (requester and taker the same) gives nothing away.
        swap: sql<'offered' | 'pending' | null>`(
          select case when r.status = 'pending' and r.target_employee_id is null then 'offered' else 'pending' end
          from scheduling.shift_swap_request r
          join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
          join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
          where r.business_id = ${shift.businessId}
            and r.status in ('pending', 'accepted')
            and r.requested_by_employee_id = ${shiftAssignment.employeeId}
            and r.target_employee_id is distinct from r.requested_by_employee_id
            and s.location_id = ${shift.locationId}
            and s.role_id = ${shift.roleId}
            and s.time_range = ${shift.timeRange}
            and ${liveShift}
          limit 1
        )`,
        reasons: {
          eligibility: unfilledShift.eligibility,
          availability: unfilledShift.availability,
          minor: unfilledShift.minor,
          dailyRest: unfilledShift.dailyRest,
          weeklyRest: unfilledShift.weeklyRest,
          nightWork: unfilledShift.nightWork,
          maxHours: unfilledShift.maxHours,
        },
      })
      .from(shift)
      .innerJoin(role, and(eq(role.id, shift.roleId), eq(role.businessId, shift.businessId)))
      .leftJoin(
        shiftAssignment,
        and(eq(shiftAssignment.shiftId, shift.id), eq(shiftAssignment.businessId, shift.businessId)),
      )
      .leftJoin(
        employee,
        and(eq(employee.id, shiftAssignment.employeeId), eq(employee.businessId, shift.businessId)),
      )
      .leftJoin(
        unfilledShift,
        and(eq(unfilledShift.shiftId, shift.id), eq(unfilledShift.businessId, shift.businessId)),
      )
      .where(and(eq(shift.periodId, periodId), eq(shift.businessId, access.businessId)))
      .orderBy(startsAt, asc(role.name), asc(shift.id));

    const byDate = new Map<string, GridShift[]>();
    const totals = { shifts: rows.length, open: 0, overrides: 0 };

    for (const row of rows) {
      const start = localParts(new Date(row.startsAt * 1000), timeZone);
      const end = localParts(new Date(row.endsAt * 1000), timeZone);
      const needsReassigning = row.employeeId !== null && row.holderErased === true;
      const isOpen = row.employeeId === null || needsReassigning;
      if (isOpen) totals.open += 1;
      if (row.isManualOverride) totals.overrides += 1;

      const shifts = byDate.get(start.date) ?? [];
      shifts.push({
        id: row.id,
        lineageId: row.lineageId,
        date: start.date,
        startTime: hhmm(start.minutes),
        endTime: hhmm(end.minutes),
        endsNextDay: end.date !== start.date,
        startsAt: row.startsAt * 1000,
        endsAt: row.endsAt * 1000,
        roleId: row.roleId,
        roleName: row.roleName,
        employeeName: isOpen ? null : personName({ firstName: row.firstName!, lastName: row.lastName! }),
        employeeId: isOpen ? null : row.employeeId,
        employeeColor: isOpen ? null : row.color,
        isOpen,
        ...(isOpen && row.noPublishedSource && { noPublishedSource: true as const }),
        ...(needsReassigning && { needsReassigning }),
        ...(!isOpen && row.swap && { swap: row.swap }),
        isManualOverride: row.isManualOverride,
        breakMinutes: row.breakMinutes,
        note: row.note,
        // No run evaluated an erased holder's shift, so a stored row explains nothing (ADR 0027).
        reasons: needsReassigning ? null : isOpen && row.reasons
          ? unfilledReasonKeys
            .map((key) => ({ key, count: row.reasons![key] }))
            .filter(({ count }) => count > 0)
          : null,
      });
      byDate.set(start.date, shifts);
    }

    // A shift outside the period's dates widens the calendar rather than
    // vanishing from it: the grid shows what the period holds, not what it
    // should have held.
    const dates = [startDate, endDate, ...byDate.keys()];
    const first = weekStart(dates.reduce((a, b) => (a < b ? a : b)));
    const lastDay = dates.reduce((a, b) => (a > b ? a : b));
    const last = dayMs(weekStart(lastDay)) + 6 * DAY_MS;

    const weeks: GridWeek[] = [];
    for (let at = dayMs(first); at <= last; at += 7 * DAY_MS) {
      const days: GridDay[] = [];
      for (let i = 0; i < 7; i += 1) {
        const date = dayAt(at + i * DAY_MS);
        days.push({
          date,
          weekday: i + 1,
          inPeriod: date >= startDate && date <= endDate,
          shifts: byDate.get(date) ?? [],
        });
      }
      weeks.push({ start: dayAt(at), days });
    }

    return { grid: { locationName, timeZone, minDailyRestHours, weeks, totals } };
  });
}
