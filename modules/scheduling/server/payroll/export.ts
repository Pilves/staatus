import { paidHoursSources, type PaidHoursSources } from '@/lib/owner/paid-hours-source';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../../db/client';
import { employee, employeeLocation, employeeRole, leaveRequest, location, payrollPeriod } from '../../../../db/schema';
import type { Tx } from '../../../../db/tx';
import { addDays } from '../../../../lib/dates';
import { accountingDates } from '../../../../lib/people/accounting-period';
import { uuidPattern } from '../../../../lib/people/input';
import { isErasedName, personName } from '../../../../lib/people/person-name';
import { hasOpenEntry, listWorkedIntervals } from '../../../attendance/server/payroll-read';
import { workedParts } from '../../rules/interval';
import { fromLocal, localParts } from '../../rules/zoned';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../access';
import { listPublishedShifts, tenantTimeZone, type ScheduledShift } from '../attendance-read';
import { leaveDaysIn, type LeaveType } from '../leave';
import { loadPayPolicy } from './pay-policy';
import { datesIn, holidaysKnown, hoursFor, payForRated, payForSalaried, type Hours, type Interval, type Pay } from './hours';
import { agreedRate, effectiveRate, loadRates, salaryInForce } from './rates';
import type { NetPayRow } from './net/operations';

// The owner's payroll export (payroll.md §4): one row per employee who worked
// at the location in the accounting period, or is its member with approved
// leave days in it, from attendance actuals when the tenant has attendance
// and from the published schedule otherwise. Part of
// scheduling (ADR 0028): scheduling's owner gate is the only access check, and
// attendance is read only through its `payroll-read.ts`.

export type PayrollError = OwnerAccessError | 'invalid_request' | 'not_published' | 'holidays_unknown';

/**
 * Published shifts as payroll on the schedule source pays them: each shift's
 * worked parts, its planned unpaid break left out (ADR 0059). Clock-ins are
 * paid as clocked, since a break there is a clock-out.
 */
async function paidShifts(tx: Tx, businessId: string, shifts: ScheduledShift[]) {
  const ids = shifts.map((shift) => shift.shiftId);
  const breaks = new Map(ids.length === 0 ? [] : (await tx.execute<{ id: string; break_minutes: number }>(sql`
    select id, break_minutes from scheduling.shift where business_id = ${businessId} and id = any(${sql.param(ids)}::uuid[])
  `)).rows.map((row) => [row.id, Number(row.break_minutes)]));
  return shifts.map((shift) => ({
    employeeId: shift.employeeId, shiftId: shift.shiftId as string | null,
    start: new Date(shift.startsAt), end: new Date(shift.endsAt), breakMinutes: breaks.get(shift.shiftId) ?? 0,
  }));
}

/** An interval's worked parts, each keeping what it was priced by (ADR 0059). */
const parts = <T extends Interval & { breakMinutes?: number }>(i: T): T[] =>
  workedParts(i).map((part) => ({ ...i, ...part }));

/** One location's accounting window, as the file and the figures read it. */
export type PayrollWindow = { id: string; locationId: string; locationName: string; from: string; to: string };

export type PayrollPeriod = PayrollWindow & {
  /** The last day is before today on the tenant's calendar; only an ended period can be closed. */
  ended: boolean;
  /** Closed wins over exported; reopening keeps the export date (ADR 0041). */
  state: 'open' | 'exported' | 'closed';
  /** Tenant-calendar dates of the first CSV download and of the close in force. */
  exportedOn: string | null;
  closedOn: string | null;
};

export type PayrollRow = Hours & {
  employeeId: string;
  /** English placeholder when `erased`; the file takes it as is, the page relabels it in the reader's locale. */
  employeeName: string;
  /** Personal data erased (§2.5). */
  erased: boolean;
  /** Euros an hour, `12.50`: the one rate all the work is paid at. Null when not set, when `rateVaries`, or with no work here (leave only). */
  rate: string | null;
  /** The work is paid at more than one role rate (ADR 0038); the amounts are summed shift by shift. */
  rateVaries?: true;
  /** Euros a month, `2500.00`: the one monthly salary in force over the period, with no hourly work (ADR 0046). */
  salary?: string;
  pay: Pay | null;
  /** Approved leave days in the period by type (`leaveDaysByType`). */
  leave: LeaveDays;
};

export type LeaveDays = Record<LeaveType, number>;

export type PayrollExport = {
  period: PayrollWindow;
  /** Which records the hours come from; the page and the file both say so. */
  source: 'attendance' | 'schedule';
  rows: PayrollRow[];
};

const query = z.object({ periodId: z.string().regex(uuidPattern) }).strict();

/**
 * One person's approved leave inside the payroll window by type, each request
 * counted by `leaveDaysIn` (owner decision 2026-10-27, the count My reports
 * shows): calendar days, a public holiday inside holiday leave excepted.
 * `isPublicHoliday` is the payroll's own calendar, so a holiday the pay policy
 * does not count is an ordinary day here as it is for the agreed hours.
 */
export function leaveDaysByType(
  leave: readonly { type: LeaveType; startDate: string; endDate: string }[],
  window: { from: string; to: string },
  isPublicHoliday: (date: string) => boolean,
): LeaveDays {
  const days: LeaveDays = { holiday: 0, sick: 0, unpaid: 0, other: 0 };
  for (const request of leave) days[request.type] += leaveDaysIn(request, window, isPublicHoliday);
  return days;
}

/** Owner-only and gated on scheduling, then one tenant transaction. */
async function payrollContext<T>(request: OwnerRequest, run: (tx: Tx, businessId: string, userId: string) => Promise<T>) {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, (tx) => run(tx, access.businessId, access.userId));
}

/**
 * A published schedule period, read as the location's accounting window that
 * ends on its last day (ADR 0023): a calendar month by default.
 */
async function periods(tx: Tx, businessId: string): Promise<PayrollPeriod[]> {
  // Published and not replaced by a newer published version; newest end first.
  const { rows: published } = await tx.execute<{ id: string; location_id: string; end_date: string }>(sql`
    select p.id, p.location_id, p.end_date::text as end_date
    from scheduling.schedule_period p
    where p.business_id = ${businessId} and p.status = 'published'
      and not exists (
        select 1 from scheduling.schedule_period n
        where n.previous_version_id = p.id and n.business_id = p.business_id and n.status = 'published'
      )
    order by p.end_date desc, p.id
  `);
  const places = await tx.select({ id: location.id, name: location.name, weeks: location.accountingPeriodWeeks })
    .from(location).where(eq(location.businessId, businessId));
  // A record exists once a period was exported or closed; keyed by dates, so
  // a republished version over the same window shares it.
  const records = await tx.select().from(payrollPeriod).where(eq(payrollPeriod.businessId, businessId));
  const timeZone = await tenantTimeZone(tx, businessId);
  const day = (at: Date | null | undefined) => (at ? localParts(at, timeZone).date : null);
  const today = day(new Date())!;
  return published.flatMap((period) => {
    const place = places.find((p) => p.id === period.location_id);
    if (!place) return [];
    const { from, to } = accountingDates(period.end_date, place.weeks);
    const record = records.find((r) => r.locationId === place.id && r.periodFrom === from && r.periodTo === to);
    const exportedOn = day(record?.exportedAt);
    const closedOn = day(record?.closedAt);
    return [{
      id: period.id, locationId: place.id, locationName: place.name, from, to, ended: to < today,
      state: closedOn ? 'closed' as const : exportedOn ? 'exported' as const : 'open' as const, exportedOn, closedOn,
    }];
  });
}

/** First export/close freezes the same source map for numerator and salary allocation. */
async function sourcesForPeriod(tx: Tx, businessId: string, period: PayrollPeriod): Promise<PaidHoursSources> {
  const [saved] = await tx.select({ sources: payrollPeriod.paidHoursSources }).from(payrollPeriod).where(and(
    eq(payrollPeriod.businessId, businessId), eq(payrollPeriod.locationId, period.locationId),
    eq(payrollPeriod.periodFrom, period.from), eq(payrollPeriod.periodTo, period.to),
  ));
  return saved?.sources ?? paidHoursSources(tx, businessId, period.from);
}

export async function listPayrollPeriods(request: OwnerRequest): Promise<{ periods: PayrollPeriod[] } | { error: PayrollError }> {
  return payrollContext(request, async (tx, businessId) => ({ periods: await periods(tx, businessId) }));
}

const closeInput = z.object({ periodId: z.string().regex(uuidPattern), closed: z.boolean() }).strict();

export type PayrollCloseError = PayrollError | 'period_not_ended' | 'entries_open';

/**
 * Close or reopen one period (ADR 0041). Closing needs the period to have
 * ended and nobody still clocked in inside it: a clock-out is never refused,
 * so it must not be able to land in a closed period. The location row is
 * taken `for no key update`, which waits for a time entry correction that is
 * checking this location (it holds the row `for share`) and holds the next
 * one back until this commits.
 */
export async function setPayrollPeriodClosed(
  request: OwnerRequest, input: unknown,
): Promise<{ period: PayrollPeriod } | { error: PayrollCloseError }> {
  const parsed = closeInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { periodId, closed } = parsed.data;
  return payrollContext(request, async (tx, businessId, userId): Promise<{ period: PayrollPeriod } | { error: PayrollCloseError }> => {
    await tx.execute(sql`select 1 from public.business where id = ${businessId} for no key update`);
    const period = (await periods(tx, businessId)).find((p) => p.id === periodId);
    if (!period) return { error: 'not_published' };
    await tx.execute(sql`
      select 1 from public.location where id = ${period.locationId} and business_id = ${businessId} for no key update
    `);
    // Business first, then location: serialize with source and time-zone saves.
    const sources = await sourcesForPeriod(tx, businessId, period);
    if (closed) {
      if (!period.ended) return { error: 'period_not_ended' };
      const timeZone = await tenantTimeZone(tx, businessId);
      if (await hasOpenEntry(tx, businessId, { locationId: period.locationId, to: fromLocal(addDays(period.to, 1), 0, timeZone) })) {
        return { error: 'entries_open' };
      }
      await tx.execute(sql`
        insert into scheduling.payroll_period as r (business_id, location_id, period_from, period_to, closed_at, closed_by_user_id, paid_hours_sources)
        values (${businessId}, ${period.locationId}, ${period.from}, ${period.to}, now(), ${userId}, ${JSON.stringify(sources)}::jsonb)
        on conflict (business_id, location_id, period_from, period_to)
          do update set closed_at = excluded.closed_at, closed_by_user_id = excluded.closed_by_user_id, paid_hours_sources = coalesce(r.paid_hours_sources, excluded.paid_hours_sources) where r.closed_at is null
      `);
    } else {
      await tx.update(payrollPeriod).set({ closedAt: null, closedByUserId: null }).where(and(
        eq(payrollPeriod.businessId, businessId), eq(payrollPeriod.locationId, period.locationId),
        eq(payrollPeriod.periodFrom, period.from), eq(payrollPeriod.periodTo, period.to),
      ));
    }
    return { period: (await periods(tx, businessId)).find((p) => p.id === periodId)! };
  });
}

/**
 * `download` is the CSV route: the first download of a period stamps its
 * `exported_at`, in the same transaction as the read it records.
 */
export async function getPayrollExport(
  request: OwnerRequest, input: unknown, { download = false }: { download?: boolean } = {},
): Promise<PayrollExport | { error: PayrollError }> {
  const parsed = query.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  return payrollContext(request, async (tx, businessId): Promise<PayrollExport | { error: PayrollError }> => {
    await tx.execute(sql`select 1 from public.business where id = ${businessId} for no key update`);
    const period = (await periods(tx, businessId)).find((p) => p.id === parsed.data.periodId);
    // A draft, a superseded version and another tenant's id all answer the
    // same: there is no published period by that id to pay from.
    if (!period) return { error: 'not_published' };
    const policy = await loadPayPolicy(tx, businessId);
    if (!policy || !holidaysKnown(policy.rules.calendar, period.from, period.to)) return { error: 'holidays_unknown' };
    const sources = await sourcesForPeriod(tx, businessId, period);
    if (download) {
      await tx.execute(sql`
        insert into scheduling.payroll_period as r (business_id, location_id, period_from, period_to, exported_at, paid_hours_sources)
        values (${businessId}, ${period.locationId}, ${period.from}, ${period.to}, now(), ${JSON.stringify(sources)}::jsonb)
        on conflict (business_id, location_id, period_from, period_to)
          do update set exported_at = excluded.exported_at, paid_hours_sources = coalesce(r.paid_hours_sources, excluded.paid_hours_sources) where r.exported_at is null
      `);
    }

    const timeZone = await tenantTimeZone(tx, businessId);
    const from = fromLocal(period.from, 0, timeZone);
    const to = fromLocal(addDays(period.to, 1), 0, timeZone);
    const useClockIns = sources[period.locationId] === 'clock-ins';
    const worked = useClockIns
      ? await listWorkedIntervals(tx, businessId, { from, to, locationId: period.locationId }) : null;
    const intervals: (Interval & { employeeId: string; shiftId: string | null; breakMinutes?: number })[] = worked
      ?? await paidShifts(tx, businessId, await listPublishedShifts(tx, businessId, { from, to, locationIds: [period.locationId] }));

    const workedIds = [...new Set(intervals.map((i) => i.employeeId))];
    // A member of the location with approved leave in the window has a row
    // without worked time too, so a month of sick leave reaches the file.
    // Membership is leave's only tie to a location; erasure removes it, so an
    // erased person still shows only through worked time.
    const members = await tx.select({ id: employeeLocation.employeeId }).from(employeeLocation)
      .where(and(eq(employeeLocation.businessId, businessId), eq(employeeLocation.locationId, period.locationId)));
    const candidates = [...new Set([...workedIds, ...members.map((m) => m.id)])];
    // Read when the file is, like every figure here: a close does not freeze
    // leave any more than it freezes the pay policy (ADR 0041).
    const approved = candidates.length === 0 ? [] : await tx.select({
      employeeId: leaveRequest.employeeId, type: leaveRequest.type, startDate: leaveRequest.startDate, endDate: leaveRequest.endDate,
    }).from(leaveRequest).where(and(
      eq(leaveRequest.businessId, businessId), eq(leaveRequest.status, 'approved'), inArray(leaveRequest.employeeId, candidates),
      lte(leaveRequest.startDate, period.to), gte(leaveRequest.endDate, period.from),
    ));
    const ids = [...new Set([...workedIds, ...approved.map((l) => l.employeeId)])];
    const people = ids.length === 0 ? [] : await tx.select({
      id: employee.id, firstName: employee.firstName, lastName: employee.lastName,
      weekly: employee.contractWeeklyHours, summed: employee.summedWorkingTime,
    }).from(employee).where(and(eq(employee.businessId, businessId), inArray(employee.id, ids)));

    // Each interval is paid at the rate in force on the day it starts (ADR
    // 0044) for the person in the role of its shift (ADR 0038). Work clocked
    // without a shift has no role of its own: it takes the rate the person's
    // roles agree on, if they do.
    const rates = await loadRates(tx, businessId);
    const shiftIds = [...new Set(intervals.flatMap((i) => i.shiftId ?? []))];
    const shiftRoles = new Map(shiftIds.length === 0 ? [] : (await tx.execute<{ id: string; role_id: string }>(sql`
      select id, role_id from scheduling.shift where business_id = ${businessId} and id = any(${sql.param(shiftIds)}::uuid[])
    `)).rows.map((row) => [row.id, row.role_id]));
    const held = ids.length === 0 ? [] : await tx.select({ employeeId: employeeRole.employeeId, roleId: employeeRole.roleId })
      .from(employeeRole).where(and(eq(employeeRole.businessId, businessId), inArray(employeeRole.employeeId, ids)));
    const rateOf = (employeeId: string, shiftId: string | null, start: Date) => {
      const date = localParts(start, timeZone).date;
      const roleId = shiftId === null ? undefined : shiftRoles.get(shiftId);
      return roleId === undefined
        ? agreedRate(rates, employeeId, held.filter((h) => h.employeeId === employeeId).map((h) => h.roleId), date)
        : effectiveRate(rates, { employeeId, roleId, date });
    };

    // A salary is the person's, not the location's: someone who also works
    // elsewhere in the window is paid here the part of it their work here is
    // of their work everywhere (ADR 0046).
    const dates = datesIn(period.from, period.to);
    const salaried = new Set(people.filter((p) => dates.some((date) => salaryInForce(rates, p.id, date) !== null)).map((p) => p.id));
    const everywhere = salaried.size === 0 ? [] : (await Promise.all(Object.entries(sources).map(async ([locationId, source]) =>
      source === 'clock-ins'
        ? listWorkedIntervals(tx, businessId, { from, to, locationId })
        : listPublishedShifts(tx, businessId, { from, to, locationIds: [locationId] }).then((shifts) => paidShifts(tx, businessId, shifts)))))
      .flat().filter((i) => salaried.has(i.employeeId)).flatMap(parts);

    const rows = people.map((person): PayrollRow => {
      // Priced by the day the shift starts (ADR 0044), then split around its break.
      const own = intervals.filter((i) => i.employeeId === person.id).map((i) => ({ ...i, rate: rateOf(person.id, i.shiftId, i.start) })).flatMap(parts);
      const terms = { contractWeeklyHours: person.weekly === null ? null : Number(person.weekly), summedWorkingTime: person.summed };
      const hours = hoursFor(own, period, timeZone, terms, policy.rules);
      const base = {
        employeeId: person.id, employeeName: personName(person), erased: isErasedName(person), ...hours,
        leave: leaveDaysByType(approved.filter((l) => l.employeeId === person.id), period, policy.rules.calendar.isPublicHoliday),
      };
      // Leave without work here: zero hours and the days, nothing priced. A
      // salary is allocated by work (ADR 0046) and leave pay is the accountant's.
      if (hours.totalMinutes === 0) return { ...base, rate: null, pay: null };
      if (salaried.has(person.id)) {
        const all = hoursFor(everywhere.filter((i) => i.employeeId === person.id), period, timeZone, terms, policy.rules).totalMinutes;
        const { salary, varies, pay } = payForSalaried(hours, own, period, timeZone, terms, policy.rules,
          (date) => salaryInForce(rates, person.id, date), all === 0 ? 1 : Math.min(1, hours.totalMinutes / all));
        return { ...base, rate: null, ...(varies ? { rateVaries: true as const } : {}), ...(salary ? { salary } : {}), pay };
      }
      const { rate, varies, pay } = payForRated(hours, own, period, timeZone, policy.rules);
      return { ...base, rate, ...(varies ? { rateVaries: true as const } : {}), pay };
    }).filter((row) => row.totalMinutes > 0 || Object.values(row.leave).some((days) => days > 0))
      .sort((a, b) => a.employeeName.localeCompare(b.employeeName, 'et') || a.employeeId.localeCompare(b.employeeId));

    return { period, source: useClockIns ? 'attendance' : 'schedule', rows };
  });
}

/**
 * Fixed and in this order; a downstream import is column-positional, so a new
 * column is a deliberate change. `monthly_salary` (ADR 0046) follows
 * `gross_pay` only when a row has a salary, so an hourly business's file is
 * unchanged, and `LEAVE_CSV_COLUMNS` close every file.
 * Hours and euros, not minutes and cents: this file is read by an accountant
 * in a spreadsheet.
 */
export const CSV_COLUMNS = [
  'employee', 'location', 'period_from', 'period_to', 'source',
  'total_hours', 'regular_hours', 'night_hours', 'holiday_hours', 'overtime_hours', 'agreed_hours',
  'hourly_rate', 'base_pay', 'night_supplement', 'holiday_supplement', 'overtime_supplement', 'gross_pay',
] as const;

/**
 * Approved leave days by type (owner decision 2026-10-27), after every other
 * column, the conditional salary and estimate ones included: each column a
 * file had before keeps its position whichever of those it carries.
 */
export const LEAVE_CSV_COLUMNS = ['holiday_leave_days', 'sick_leave_days', 'unpaid_leave_days', 'other_leave_days'] as const;
const leaveOrder = ['holiday', 'sick', 'unpaid', 'other'] as const satisfies readonly LeaveType[];

/**
 * UTF-8 with a byte order mark and `;` between fields, which is what Excel in
 * an Estonian locale opens without the import wizard; a decimal comma when
 * `decimalComma`. A field is quoted when it holds the separator, a quote or a
 * line break, and text a spreadsheet would run as a formula gets a leading
 * apostrophe.
 */
export function payrollCsv(
  data: PayrollExport,
  decimalComma: boolean,
  /**
   * The net pay estimate (ADR 0034), only when the owner turned it on and the
   * period could be estimated. Its columns follow `monthly_salary`, each named
   * `estimate_…`, and every row repeats `note`, the estimate label.
   */
  estimates?: { lineCodes: readonly string[]; rows: NetPayRow[]; note: string },
): { csv: string; filename: string } {
  const number = (value: number | null | undefined, divisor: number) =>
    value === null || value === undefined ? '' : (value / divisor).toFixed(2).replace('.', decimalComma ? ',' : '.');
  const text = (value: string) => {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[;"\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  /** Amounts per line code, net and employer cost; empty where the employee has no profile or no rate. */
  const estimateFields = (all: NonNullable<typeof estimates>, employeeId: string) => {
    const found = all.rows.find((r) => r.employeeId === employeeId);
    const estimate = found && 'estimate' in found ? found.estimate : null;
    return [
      ...all.lineCodes.map((code) => number(estimate?.lines.find((l) => l.code === code)?.amountCents, 100)),
      number(estimate?.netCents, 100), number(estimate?.employerCostCents, 100), text(all.note),
    ];
  };
  const salaried = data.rows.some((row) => row.salary !== undefined);
  const lines = data.rows.map((row) => [
    text(row.employeeName), text(data.period.locationName), data.period.from, data.period.to, data.source,
    number(row.totalMinutes, 60),
    number(row.overtimeMinutes === null ? null : row.totalMinutes - row.overtimeMinutes, 60),
    number(row.nightMinutes, 60), number(row.holidayMinutes, 60),
    number(row.overtimeMinutes, 60), number(row.agreedMinutes, 60),
    row.rate === null ? '' : number(Number(row.rate) * 100, 100),
    number(row.pay?.baseCents, 100), number(row.pay?.nightCents, 100), number(row.pay?.holidayCents, 100),
    number(row.pay?.overtimeCents, 100), number(row.pay?.grossCents, 100),
    ...(salaried ? [row.salary === undefined ? '' : number(Number(row.salary) * 100, 100)] : []),
    ...(estimates ? estimateFields(estimates, row.employeeId) : []),
    ...leaveOrder.map((type) => String(row.leave[type])),
  ].join(';'));
  const columns = salaried ? [...CSV_COLUMNS, 'monthly_salary'] : CSV_COLUMNS;
  const header = [
    ...columns,
    ...(estimates ? [...estimates.lineCodes.map((code) => `estimate_${code}`), 'estimate_net_pay', 'estimate_employer_cost', 'estimate_note'] : []),
    ...LEAVE_CSV_COLUMNS,
  ];
  const csv = `﻿${[header.join(';'), ...lines, ''].join('\r\n')}`;
  return { csv, filename: `staatus-payroll-${data.period.from}-${data.period.to}.csv` };
}
