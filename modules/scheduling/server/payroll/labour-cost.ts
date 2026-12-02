import { and, eq, inArray, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../../db/client';
import { employee } from '../../../../db/schema';
import { uuidPattern } from '../../../../lib/people/input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../access';
import { tenantTimeZone } from '../attendance-read';
import { datesIn, holidaysKnown, hoursFor, payForRated, payForSalaried, type Hours, type Interval, type Pay, type PayRules } from './hours';
import { loadPayPolicy } from './pay-policy';
import { effectiveRate, loadRates, salaryInForce, type RateEntry } from './rates';
import { localParts } from '../../rules/zoned';
import { workedParts } from '../../rules/interval';

// The estimated labour cost of one period's assigned shifts: the
// payroll arithmetic of `hours.ts` run over the draft or published shifts as
// they stand, so the owner sees what a schedule costs before it is published.
// Owner-only like the rest of payroll (payroll.md §3c.1): a manager or an
// employee gets `forbidden` and the pages show nothing. No table of its own.

export type LabourCostError = OwnerAccessError | 'invalid_id' | 'not_found' | 'holidays_unknown';

export type LabourCostRow = Hours & {
  employeeId: string;
  employeeName: string;
  /** Personal data erased (§2.5): the page names the row without the `[deleted]` placeholder. */
  erased: boolean;
  /** Euros an hour, `12.50`: the one rate every shift is paid at. Null when not set (no amounts) or when `rateVaries`. */
  rate: string | null;
  /** The shifts are paid at more than one role rate (ADR 0038); the amounts are summed shift by shift. */
  rateVaries?: true;
  /** Euros a month: the one monthly salary in force over the period, with no hourly work (ADR 0046). */
  salary?: string;
  pay: Pay | null;
};

export type LabourCost = {
  period: { id: string; startDate: string; endDate: string; status: string };
  /** Sorted by name; everyone assigned to at least one shift of the period. */
  rows: LabourCostRow[];
  /** Gross of the priced rows; the cost of the unpriced ones is unknown, never zero. */
  grossCents: number;
  totalMinutes: number;
  /** People assigned in the period who have no rate. */
  unpriced: number;
};

export type LabourCostPerson = {
  id: string;
  name: string;
  contractWeeklyHours: number | null;
  summedWorkingTime: boolean;
  erased?: boolean;
};

/**
 * Pure: every person's hours inside the period's own dates, each shift priced
 * at the rate in force on the day it starts (ADR 0044) for the person in the
 * shift's role (ADR 0038). Overtime is judged against the period alone (week
 * by week, or the period total under summed working time), not the accounting
 * window, so a draft shorter than the month reads as an estimate of itself.
 * A salaried person (ADR 0046) costs their salary's share of the period's days
 * in full, also when they work at another location too. A shift's planned
 * unpaid break is not paid (ADR 0059): it is priced, then split around it.
 */
export function labourCostFor(
  shifts: (Interval & { employeeId: string; roleId: string; breakMinutes?: number })[],
  people: LabourCostPerson[],
  window: { from: string; to: string },
  timeZone: string,
  rules: PayRules,
  rates: RateEntry[],
): Pick<LabourCost, 'rows' | 'grossCents' | 'totalMinutes' | 'unpriced'> {
  const rows = people.map((person): LabourCostRow => {
    const own = shifts.filter((s) => s.employeeId === person.id)
      .map((s) => ({ ...s, rate: effectiveRate(rates, { employeeId: person.id, roleId: s.roleId, date: localParts(s.start, timeZone).date }) }))
      .flatMap((s) => workedParts(s).map((part) => ({ ...s, ...part })));
    const terms = { contractWeeklyHours: person.contractWeeklyHours, summedWorkingTime: person.summedWorkingTime };
    const hours = hoursFor(own, window, timeZone, terms, rules);
    const base = { employeeId: person.id, employeeName: person.name, erased: person.erased ?? false, ...hours };
    const salaryOn = (date: string) => salaryInForce(rates, person.id, date);
    if (datesIn(window.from, window.to).some((date) => salaryOn(date) !== null)) {
      const { salary, varies, pay } = payForSalaried(hours, own, window, timeZone, terms, rules, salaryOn);
      return { ...base, rate: null, ...(varies ? { rateVaries: true as const } : {}), ...(salary ? { salary } : {}), pay };
    }
    const { rate, varies, pay } = payForRated(hours, own, window, timeZone, rules);
    return { ...base, rate, ...(varies ? { rateVaries: true as const } : {}), pay };
  }).filter((row) => row.totalMinutes > 0)
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName, 'et') || a.employeeId.localeCompare(b.employeeId));
  return {
    rows,
    grossCents: rows.reduce((sum, row) => sum + (row.pay?.grossCents ?? 0), 0),
    totalMinutes: rows.reduce((sum, row) => sum + row.totalMinutes, 0),
    unpriced: rows.filter((row) => row.pay === null).length,
  };
}

/** One read: the period, its assigned shifts and the people on them, under the owner gate and the tenant context. */
export async function getLabourCost(request: OwnerRequest, periodId: string): Promise<{ cost: LabourCost } | { error: LabourCostError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  const { businessId } = access;

  return withTenantContext(businessId, async (tx): Promise<{ cost: LabourCost } | { error: LabourCostError }> => {
    const { rows: meta } = await tx.execute<{ start_date: string; end_date: string; status: string }>(sql`
      select start_date::text as start_date, end_date::text as end_date, status::text as status
      from scheduling.schedule_period where id = ${periodId} and business_id = ${businessId}
    `);
    const period = meta[0];
    if (!period) return { error: 'not_found' };
    const window = { from: period.start_date, to: period.end_date };
    const policy = await loadPayPolicy(tx, businessId);
    if (!policy || !holidaysKnown(policy.rules.calendar, window.from, window.to)) return { error: 'holidays_unknown' };

    // An erased person's work that has not started will not happen (ADR 0027:
    // the shift is open), so it costs nothing; what they already worked stays.
    const { rows: assigned } = await tx.execute<{ employee_id: string; starts_at: string; ends_at: string; role_id: string; break_minutes: number }>(sql`
      select a.employee_id, lower(s.time_range)::text as starts_at, upper(s.time_range)::text as ends_at, s.role_id, s.break_minutes
      from scheduling.shift_assignment a
      join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
      join public.employee e on e.id = a.employee_id and e.business_id = a.business_id
      where a.business_id = ${businessId} and s.period_id = ${periodId}
        and not (e.erased_at is not null and lower(s.time_range) > now())
    `);
    const shifts = assigned.map((r) => ({ employeeId: r.employee_id, start: new Date(r.starts_at), end: new Date(r.ends_at), roleId: r.role_id, breakMinutes: Number(r.break_minutes) }));
    const ids = [...new Set(shifts.map((s) => s.employeeId))];
    const people = ids.length === 0 ? [] : (await tx.select({
      id: employee.id, firstName: employee.firstName, lastName: employee.lastName,
      weekly: employee.contractWeeklyHours, summed: employee.summedWorkingTime,
      erasedAt: employee.erasedAt,
    }).from(employee).where(and(eq(employee.businessId, businessId), inArray(employee.id, ids))))
      .map((p): LabourCostPerson => ({
        id: p.id, name: `${p.firstName} ${p.lastName}`,
        contractWeeklyHours: p.weekly === null ? null : Number(p.weekly), summedWorkingTime: p.summed,
        erased: p.erasedAt !== null,
      }));

    const timeZone = await tenantTimeZone(tx, businessId);
    return {
      cost: {
        period: { id: periodId, startDate: window.from, endDate: window.to, status: period.status },
        ...labourCostFor(shifts, people, window, timeZone, policy.rules, await loadRates(tx, businessId)),
      },
    };
  });
}
