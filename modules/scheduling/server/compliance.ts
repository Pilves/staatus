import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import { erasedPersonLabel, isErasedName, personName } from '../../../lib/people/person-name';
import { hasDailyRest } from '../rules/daily-rest';
import { type Interval, HOUR_MS, hours, hoursWithin, intersect, merge, overlaps } from '../rules/interval';
import { withinMaxHours } from '../rules/max-hours';
import { accountingCapHours, isMinorAt, isSchoolHoliday, minorBracket, minorRulesAllow } from '../rules/minor';
import { nightWorkCheck } from '../rules/night-work';
import { breakTooShort } from '../rules/breaks';
import { hasWeeklyRest, weeklyRestMinimum } from '../rules/weekly-rest';
import { fromLocal, localDates, localParts } from '../rules/zoned';
import { AccountingWindowTooShortError, loadSnapshot } from './generator/load';
import { UnknownJurisdictionError } from '../rules/jurisdiction';
import type { EmployeeRow, ShiftRow, Snapshot } from './generator/types';

/**
 * Compliance report against the Employment Contracts Act (Töölepingu seadus,
 * TLS) for one period and the accounting period around it (* scheduling spec §3.4 "Compliance report").
 *
 * The report is a second reading of the rules the generator and the precheck
 * already run (`modules/scheduling/rules/**`): every assigned shift of the
 * period is put through the same functions, against everything the person
 * works in the accounting window, and each refusal becomes one finding. No
 * rule lives here. A section of the Act the rules do not implement is listed
 * as not checked rather than guessed at, so the report never claims more than
 * the rules can prove.
 */

/** The rules the report runs, each with the section of the Act it stands for. */
export type ComplianceRule = 'daily_rest' | 'weekly_rest' | 'max_hours' | 'minor' | 'overlap' | 'night_work' | 'breaks';

export const RULE_SECTIONS: Record<ComplianceRule, string> = {
  daily_rest: '§ 51',
  weekly_rest: '§ 52',
  max_hours: '§ 43–46',
  minor: '§ 43, § 49, § 51',
  overlap: '§ 43',
  night_work: '§ 50',
  breaks: '§ 47',
};

/**
 * The sections of the Act no rule in `rules/**` implements; reported as such,
 * never inferred. `night_work_annual` and `night_work_hazard` are the two
 * doors of § 50 `rules/night-work.ts` cannot open: a third of the annual
 * working time at night, and the hazardous-work cap of eight hours in any 24.
 */
export const NOT_CHECKED = ['night_work_annual', 'night_work_hazard', 'holiday_eve', 'overtime'] as const;
export type NotChecked = (typeof NOT_CHECKED)[number];

/**
 * A violation is a minimum the Act itself sets. A warning is the contract's
 * own agreed cap (`employee.max_weekly_hours`), which overtime by agreement
 * (§ 44) may lawfully exceed — the owner decides, the report only says. A
 * break shorter than § 47's is a warning too: a paid break is planned as 0
 * (ADR 0059), so the schedule cannot show that it was not given.
 */
export type ComplianceSeverity = 'violation' | 'warning';

export const RULE_SEVERITY: Record<ComplianceRule, ComplianceSeverity> = {
  daily_rest: 'violation',
  weekly_rest: 'violation',
  max_hours: 'warning',
  minor: 'violation',
  overlap: 'violation',
  night_work: 'violation',
  breaks: 'warning',
};

/**
 * The numbers behind a finding, so the page and the CSV can each print the
 * sentence in their own language. Hours are exact (a DST night counts its
 * real length); instants are formatted by the caller in the tenant zone.
 */
export type ComplianceDetail =
  | { kind: 'daily_rest'; restHours: number; requiredHours: number; restFrom: Date; restTo: Date }
  | { kind: 'weekly_rest'; restHours: number; requiredHours: number; windowFrom: Date; windowTo: Date; summedWorkingTime: boolean }
  /** `monthlyCap` is the person's monthly limit on a monthly business (ADR 0045), else null. */
  | { kind: 'max_hours'; hours: number; capHours: number; weeklyCap: number; monthlyCap: number | null; windowFrom: Date; windowTo: Date }
  | { kind: 'overlap'; shiftFrom: Date; shiftTo: Date; otherFrom: Date; otherTo: Date }
  | { kind: 'minor_night'; shiftFrom: Date; shiftTo: Date; nightFromHour: number; nightToHour: number }
  | { kind: 'minor_daily'; date: string; hours: number; capHours: number; schoolTerm: boolean }
  | { kind: 'minor_weekly'; hours: number; capHours: number; windowFrom: Date; windowTo: Date; schoolTerm: boolean }
  | { kind: 'minor_rest'; restHours: number; requiredHours: number; restFrom: Date; restTo: Date }
  | { kind: 'minor_bracket'; shiftFrom: Date; shiftTo: Date }
  | { kind: 'night_work'; hours: number; capHours: number; nightHours: number; windowFrom: Date; windowTo: Date }
  /** The person's shifts of more than `afterHours` worked with less than `requiredMinutes` of unpaid break; `shortestMinutes` is the least planned. */
  | { kind: 'breaks'; shifts: number; shortestMinutes: number; requiredMinutes: number; afterHours: number; firstFrom: Date; lastTo: Date };

export type ComplianceFinding = {
  employeeId: string;
  rule: ComplianceRule;
  section: string;
  severity: ComplianceSeverity;
  /** Local dates the finding spans, inclusive, `YYYY-MM-DD`. */
  from: string;
  to: string;
  /** The period's shifts the finding is about. */
  shiftIds: string[];
  /** One of those shifts is a manual override (§3.2): the manager, not the generator, made it so. */
  isManualOverride: boolean;
  detail: ComplianceDetail;
};

export type EmployeeTotals = {
  employeeId: string;
  /** Hours of this period's shifts. */
  periodHours: number;
  /** Hours inside the accounting window: the current version of every period in it, this one included (ADR 0050). */
  accountingHours: number;
  /**
   * `max_weekly_hours` × accounting weeks, lowered on a minor's days to their
   * bracket's weekly cap (`accountingCapHours`); null when nothing caps them.
   */
  capHours: number | null;
  weeklyCap: number | null;
  isMinor: boolean;
  summedWorkingTime: boolean;
};

export type ComplianceVerdict = { kind: 'compliant' } | { kind: 'issues'; count: number };

export type ComplianceReport = {
  verdict: ComplianceVerdict;
  /** By employee, violations before warnings, then by date. */
  findings: ComplianceFinding[];
  totals: EmployeeTotals[];
  checked: ComplianceRule[];
  notChecked: NotChecked[];
  accountingWindow: { from: string; to: string; weeks: number };
};

export type ComplianceSnapshot = Pick<
  Snapshot,
  'rules' | 'timeZone' | 'accountingPeriodWeeks' | 'hoursBasis' | 'monthWeeks' | 'accountingWindow' | 'shifts' | 'employees' | 'worked'
>;

const WEEK_MS = 7 * 24 * HOUR_MS;
const round = (value: number) => Math.round(value * 100) / 100;

/** The longest continuous rest inside `window`, the way `rules/weekly-rest.ts` measures it. */
function longestRest(intervals: Interval[], window: Interval): Interval {
  const busy = merge(intervals.map((i) => intersect(i, window)).filter((i): i is Interval => i !== null));
  let cursor = window.start.getTime();
  let best: Interval = { start: window.start, end: window.start };
  for (const b of busy) {
    if (b.start.getTime() - cursor > hours(best) * HOUR_MS) best = { start: new Date(cursor), end: b.start };
    cursor = Math.max(cursor, b.end.getTime());
  }
  if (window.end.getTime() - cursor > hours(best) * HOUR_MS) best = { start: new Date(cursor), end: window.end };
  return best;
}

/** The shortest rest around `candidate`: the gap to the nearest other shift, as an interval. */
function shortestRest(candidate: Interval, existing: Interval[]): { gap: Interval; other: Interval } | null {
  let found: { gap: Interval; other: Interval } | null = null;
  for (const other of existing) {
    if (overlaps(candidate, other)) continue;
    const gap = other.end.getTime() <= candidate.start.getTime()
      ? { start: other.end, end: candidate.start }
      : { start: candidate.end, end: other.start };
    if (!found || hours(gap) < hours(found.gap)) found = { gap, other };
  }
  return found;
}

/**
 * Why the minors rule refused the shift, read from the same bracket and in the
 * same order `minorRulesAllow` checks. Diagnosis only: the finding exists
 * because `minorRulesAllow` said no, and this names which of its four limits
 * the numbers cross.
 */
function minorDetail(
  candidate: Interval,
  existing: Interval[],
  person: EmployeeRow,
  snapshot: ComplianceSnapshot,
): ComplianceDetail {
  const { rules, timeZone } = snapshot;
  const bracket = minorBracket(rules.minor, person.dateOfBirth, person.compulsoryEducation, candidate.start);
  const schoolTerm = (date: string) => Boolean(bracket.term) && !isSchoolHoliday(date, rules.minor);
  const caps = (date: string) => (schoolTerm(date) ? bracket.term! : bracket.max);

  for (const date of localDates(new Date(candidate.start.getTime() - 24 * HOUR_MS), candidate.end, timeZone)) {
    const night = {
      start: fromLocal(date, bracket.nightCutoffHour * 60, timeZone),
      end: fromLocal(date, (24 + rules.minor.nightStartHour) * 60, timeZone),
    };
    if (overlaps(candidate, night)) {
      return {
        kind: 'minor_night', shiftFrom: candidate.start, shiftTo: candidate.end,
        nightFromHour: bracket.nightCutoffHour, nightToHour: rules.minor.nightStartHour,
      };
    }
  }
  for (const date of localDates(candidate.start, candidate.end, timeZone)) {
    const day = { start: fromLocal(date, 0, timeZone), end: fromLocal(date, 24 * 60, timeZone) };
    const worked = [candidate, ...existing].reduce((sum, i) => sum + hoursWithin(i, day), 0);
    if (worked > caps(date).daily) {
      return { kind: 'minor_daily', date, hours: round(worked), capHours: caps(date).daily, schoolTerm: schoolTerm(date) };
    }
  }
  const week = { start: new Date(candidate.end.getTime() - WEEK_MS), end: candidate.end };
  const weekly = [candidate, ...existing].reduce((sum, i) => sum + hoursWithin(i, week), 0);
  const weekDates = localDates(week.start, week.end, timeZone);
  const weeklyCap = weekDates.reduce((strictest, date) => Math.min(strictest, caps(date).weekly), Infinity);
  if (weekly > weeklyCap) {
    return {
      kind: 'minor_weekly', hours: round(weekly), capHours: weeklyCap, windowFrom: week.start, windowTo: week.end,
      schoolTerm: weekDates.some(schoolTerm),
    };
  }
  if (!hasDailyRest(candidate, existing, bracket.minDailyRestHours)) {
    const rest = shortestRest(candidate, existing);
    if (rest) {
      return {
        kind: 'minor_rest', restHours: round(hours(rest.gap)), requiredHours: bracket.minDailyRestHours,
        restFrom: rest.gap.start, restTo: rest.gap.end,
      };
    }
  }
  return { kind: 'minor_bracket', shiftFrom: candidate.start, shiftTo: candidate.end };
}

type Draft = Omit<ComplianceFinding, 'section' | 'severity'>;

const severityRank: Record<ComplianceSeverity, number> = { violation: 0, warning: 1 };

/**
 * Runs the rules over every assigned shift of the period (§3.4 filters 3–6
 * plus the overlap the precheck names first) and sums each person's hours.
 *
 * "Existing" for a shift is everything else the person works in the load
 * window — the current version of every other period, this period's other shifts — so a rest or hours
 * breach across a period boundary is seen, as the generator sees it. A
 * daily-rest or overlap breach is one finding per pair of shifts, weekly rest
 * one per run of consecutive shifts without a long enough gap, and the hours
 * cap one per person, because the sum is the same whichever shift is asked.
 */
export function evaluateCompliance(snapshot: ComplianceSnapshot): ComplianceReport {
  const { timeZone, accountingWindow, accountingPeriodWeeks, rules } = snapshot;
  const localDate = (at: Date) => localParts(at, timeZone).date;
  const shiftsBy = new Map<string, ShiftRow[]>();
  for (const shift of snapshot.shifts) {
    if (shift.assignedEmployeeId === null) continue;
    shiftsBy.set(shift.assignedEmployeeId, [...(shiftsBy.get(shift.assignedEmployeeId) ?? []), shift]);
  }

  const findings: ComplianceFinding[] = [];
  const totals: EmployeeTotals[] = [];
  const windowDates = localDates(accountingWindow.start, accountingWindow.end, timeZone);
  const seen = new Set<string>();
  const push = (draft: Draft) => {
    findings.push({ ...draft, section: RULE_SECTIONS[draft.rule], severity: RULE_SEVERITY[draft.rule] });
  };

  for (const person of snapshot.employees) {
    const own = shiftsBy.get(person.id);
    if (!own) continue;
    // Keyed by shift so this period's row wins over the worked set's copy of it.
    const all = new Map<string, Interval>();
    for (const w of snapshot.worked) {
      if (w.employeeId === person.id) all.set(w.shiftId, { start: w.start, end: w.end, breakMinutes: w.breakMinutes });
    }
    for (const s of own) all.set(s.id, { start: s.start, end: s.end, breakMinutes: s.breakMinutes });
    const existingFor = (shiftId: string): Interval[] =>
      [...all.entries()].filter(([id]) => id !== shiftId).map(([, i]) => i);
    // A breach between two shifts belongs to both when both are this period's,
    // so an override on either side is flagged whichever was read first.
    const pair = (shift: ShiftRow, other: Interval) => {
      const shifts = [shift, ...own.filter((s) => s.id !== shift.id && s.start.getTime() === other.start.getTime() && s.end.getTime() === other.end.getTime())];
      return { shiftIds: shifts.map((s) => s.id), isManualOverride: shifts.some((s) => s.isManualOverride) };
    };

    let nightRun: { shifts: ShiftRow[]; worst: Extract<ComplianceDetail, { kind: 'night_work' }> } | null = null;
    const closeNightRun = () => {
      if (!nightRun) return;
      push({
        employeeId: person.id, rule: 'night_work',
        from: localDate(nightRun.shifts[0].start), to: localDate(nightRun.shifts[nightRun.shifts.length - 1].start),
        shiftIds: nightRun.shifts.map((s) => s.id),
        isManualOverride: nightRun.shifts.some((s) => s.isManualOverride),
        detail: nightRun.worst,
      });
      nightRun = null;
    };
    let weeklyRun: { shifts: ShiftRow[]; worst: Extract<ComplianceDetail, { kind: 'weekly_rest' }> } | null = null;
    const closeWeeklyRun = () => {
      if (!weeklyRun) return;
      push({
        employeeId: person.id, rule: 'weekly_rest',
        from: localDate(weeklyRun.shifts[0].start), to: localDate(weeklyRun.shifts[weeklyRun.shifts.length - 1].start),
        shiftIds: weeklyRun.shifts.map((s) => s.id),
        isManualOverride: weeklyRun.shifts.some((s) => s.isManualOverride),
        detail: weeklyRun.worst,
      });
      weeklyRun = null;
    };

    for (const shift of own) {
      const candidate: Interval = { start: shift.start, end: shift.end, breakMinutes: shift.breakMinutes };
      const existing = existingFor(shift.id);
      const date = localDate(shift.start);
      const pairKey = (rule: ComplianceRule, other: Interval) =>
        `${rule}:${person.id}:${[shift.start.getTime(), other.start.getTime()].sort((a, b) => a - b).join(':')}`;

      // An overlap first and by its own name; the rest rules also fail on it
      // and would send the reader to the evening before (`rules/precheck.ts`).
      const overlapping = existing.filter((other) => overlaps(candidate, other));
      for (const other of overlapping) {
        const key = pairKey('overlap', other);
        if (seen.has(key)) continue;
        seen.add(key);
        push({
          employeeId: person.id, rule: 'overlap', from: date, to: localDate(new Date(Math.max(shift.end.getTime() - 1, shift.start.getTime()))),
          ...pair(shift, other),
          detail: { kind: 'overlap', shiftFrom: shift.start, shiftTo: shift.end, otherFrom: other.start, otherTo: other.end },
        });
      }

      let minorRest = false;
      if (isMinorAt(person.isMinor, person.dateOfBirth, shift.start)
        && !minorRulesAllow(candidate, existing, person, rules, timeZone)) {
        const detail = minorDetail(candidate, existing, person, snapshot);
        minorRest = detail.kind === 'minor_rest';
        // A rest breach is between two shifts, so it is one finding for the pair.
        const rest = minorRest ? shortestRest(candidate, existing) : null;
        const key = rest ? pairKey('minor', rest.other) : `minor:${shift.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          push({
            employeeId: person.id, rule: 'minor', from: date, to: date,
            ...(rest ? pair(shift, rest.other) : { shiftIds: [shift.id], isManualOverride: shift.isManualOverride }),
            detail,
          });
        }
      }

      // The minor's longer rest already covers the adult 11 h (§3.4 filter 4).
      if (overlapping.length === 0 && !minorRest && !hasDailyRest(candidate, existing, rules.minDailyRestHours)) {
        const rest = shortestRest(candidate, existing);
        if (rest) {
          const key = pairKey('daily_rest', rest.other);
          if (!seen.has(key)) {
            seen.add(key);
            push({
              employeeId: person.id, rule: 'daily_rest', from: localDate(rest.gap.start), to: localDate(rest.gap.end),
              ...pair(shift, rest.other),
              detail: {
                kind: 'daily_rest', restHours: round(hours(rest.gap)), requiredHours: rules.minDailyRestHours,
                restFrom: rest.gap.start, restTo: rest.gap.end,
              },
            });
          }
        }
      }

      const minWeeklyRest = weeklyRestMinimum(rules, person, candidate, existing, accountingWindow, accountingPeriodWeeks);
      if (overlapping.length === 0 && !hasWeeklyRest(candidate, existing, minWeeklyRest)) {
        const window = { start: new Date(shift.end.getTime() - WEEK_MS), end: shift.end };
        const rest = longestRest([candidate, ...existing], window);
        const detail: Extract<ComplianceDetail, { kind: 'weekly_rest' }> = {
          kind: 'weekly_rest', restHours: round(hours(rest)), requiredHours: minWeeklyRest,
          windowFrom: window.start, windowTo: window.end,
          summedWorkingTime: person.summedWorkingTime && minWeeklyRest !== rules.minWeeklyRestHours,
        };
        if (weeklyRun) {
          weeklyRun.shifts.push(shift);
          if (detail.restHours < weeklyRun.worst.restHours) weeklyRun.worst = detail;
        } else {
          weeklyRun = { shifts: [shift], worst: detail };
        }
      } else {
        closeWeeklyRun();
      }

      // A night worker's seven-day average (§ 50); a run of failing nights is one finding with the heaviest week.
      const night = nightWorkCheck(candidate, existing, rules.nightWork, timeZone);
      if (overlapping.length === 0 && !night.ok) {
        const detail: Extract<ComplianceDetail, { kind: 'night_work' }> = {
          kind: 'night_work', hours: round(night.hours), capHours: night.capHours, nightHours: round(night.nightHours),
          windowFrom: night.windowFrom, windowTo: night.windowTo,
        };
        if (nightRun) {
          nightRun.shifts.push(shift);
          if (detail.hours > nightRun.worst.hours) nightRun.worst = detail;
        } else {
          nightRun = { shifts: [shift], worst: detail };
        }
      } else {
        closeNightRun();
      }
    }
    closeWeeklyRun();
    closeNightRun();

    // § 47, one finding per person over every shift of the period it names.
    const short = own.filter((shift) => breakTooShort(shift, rules.breaks));
    if (short.length > 0) {
      push({
        employeeId: person.id, rule: 'breaks',
        from: localDate(short[0].start), to: localDate(short[short.length - 1].start),
        shiftIds: short.map((s) => s.id), isManualOverride: short.some((s) => s.isManualOverride),
        detail: {
          kind: 'breaks', shifts: short.length, shortestMinutes: Math.min(...short.map((s) => s.breakMinutes ?? 0)),
          requiredMinutes: rules.breaks.minMinutes, afterHours: rules.breaks.afterMinutes / 60,
          firstFrom: short[0].start, lastTo: short[short.length - 1].end,
        },
      });
    }

    const first = own[0];
    const others = existingFor(first.id);
    const accountingHours = [...all.values()].reduce((sum, i) => sum + hoursWithin(i, accountingWindow), 0);
    if (!withinMaxHours({ start: first.start, end: first.end, breakMinutes: first.breakMinutes }, others, accountingWindow, person.maxWeeklyHours, accountingPeriodWeeks)) {
      push({
        employeeId: person.id, rule: 'max_hours',
        from: localDate(accountingWindow.start), to: localDate(new Date(accountingWindow.end.getTime() - 1)),
        shiftIds: own.map((s) => s.id), isManualOverride: own.some((s) => s.isManualOverride),
        detail: {
          kind: 'max_hours', hours: round(accountingHours), capHours: round(person.maxWeeklyHours! * accountingPeriodWeeks),
          weeklyCap: person.maxWeeklyHours!,
          monthlyCap: snapshot.hoursBasis === 'month' ? round(person.maxWeeklyHours! * snapshot.monthWeeks) : null,
          windowFrom: accountingWindow.start, windowTo: accountingWindow.end,
        },
      });
    }

    totals.push({
      employeeId: person.id,
      periodHours: round(own.reduce((sum, s) => sum + hours(s), 0)),
      accountingHours: round(accountingHours),
      capHours: accountingCapHours(person, rules, windowDates, timeZone),
      weeklyCap: person.maxWeeklyHours,
      isMinor: isMinorAt(person.isMinor, person.dateOfBirth, first.start),
      summedWorkingTime: person.summedWorkingTime,
    });
  }

  findings.sort((a, b) =>
    a.employeeId.localeCompare(b.employeeId)
    || severityRank[a.severity] - severityRank[b.severity]
    || a.from.localeCompare(b.from)
    || a.rule.localeCompare(b.rule));

  return {
    verdict: findings.length === 0 ? { kind: 'compliant' } : { kind: 'issues', count: findings.length },
    findings,
    totals,
    checked: ['daily_rest', 'weekly_rest', 'max_hours', 'minor', 'overlap', 'night_work', 'breaks'],
    notChecked: [...NOT_CHECKED],
    accountingWindow: {
      from: localDate(accountingWindow.start),
      to: localDate(new Date(accountingWindow.end.getTime() - 1)),
      weeks: accountingPeriodWeeks,
    },
  };
}

export type PeriodCompliance = {
  period: {
    id: string;
    locationId: string;
    locationName: string;
    startDate: string;
    endDate: string;
    status: 'idle' | 'generating' | 'draft' | 'published' | 'superseded';
    version: number;
  };
  timeZone: string;
  /** Display names of everyone in the report; an erased person (§2.5) has no entry and is labelled by the reader. */
  employees: Record<string, string>;
  report: ComplianceReport;
};

export type ComplianceError = OwnerAccessError | 'invalid_id' | 'accounting_window_too_short' | 'unknown_jurisdiction';

/**
 * The report for one period, under the caller's location scope like every
 * other period read. Loads the generator's own snapshot — the period's shifts
 * with their assignments, plus the current version of every other period in the accounting window
 * widened by a week (ADR 0050) — so the report judges the same facts the generator did.
 * A published period's own shifts are in that worked set already; a draft's
 * are read from the period's shift rows. The two are keyed by shift, so
 * neither counts twice.
 */
export async function getCompliance(
  request: OwnerRequest,
  periodId: string,
): Promise<{ compliance: PeriodCompliance } | { error: ComplianceError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  const { businessId } = access;

  return withTenantContext(businessId, async (tx) => {
    const meta = await tx.execute(sql`
      select p.location_id, l.name as location_name, p.start_date, p.end_date, p.status, p.version
      from scheduling.schedule_period p
      join public.location l on l.id = p.location_id and l.business_id = p.business_id
      where p.id = ${periodId} and p.business_id = ${businessId}
    `);
    const row = meta.rows[0];
    if (!row) return { error: 'not_found' as ComplianceError };
    if (!inLocationScope(access, String(row.location_id))) return { error: 'forbidden' as ComplianceError };

    let snapshot: Snapshot;
    try {
      snapshot = await loadSnapshot(tx, businessId, periodId);
    } catch (error) {
      if (error instanceof AccountingWindowTooShortError) return { error: 'accounting_window_too_short' as ComplianceError };
      if (error instanceof UnknownJurisdictionError) return { error: 'unknown_jurisdiction' as ComplianceError };
      throw error;
    }
    const report = evaluateCompliance(snapshot);

    const ids = [...new Set(snapshot.shifts.flatMap((s) => (s.assignedEmployeeId ? [s.assignedEmployeeId] : [])))];
    const employees: Record<string, string> = {};
    if (ids.length > 0) {
      const names = await tx.execute(sql`
        select id, first_name, last_name from public.employee
        where business_id = ${businessId} and id = any(${sql.param(ids)}::uuid[])
      `);
      for (const n of names.rows) {
        const person = { firstName: String(n.first_name), lastName: String(n.last_name) };
        // Left out rather than named: the page and the file then label the row in their own locale.
        if (!isErasedName(person)) employees[String(n.id)] = personName(person);
      }
    }

    return {
      compliance: {
        period: {
          id: periodId,
          locationId: String(row.location_id),
          locationName: String(row.location_name),
          startDate: String(row.start_date),
          endDate: String(row.end_date),
          status: String(row.status) as PeriodCompliance['period']['status'],
          version: Number(row.version),
        },
        timeZone: snapshot.timeZone,
        employees,
        report,
      },
    };
  });
}

/** RFC 4180 §2.2: CRLF ends every record, the header and the last one included. */
const CRLF = '\r\n';

/**
 * Fixed and in this order: one record per finding, then two per person — the
 * hours of this period and the hours of the accounting period against the cap.
 * Language-neutral on purpose (rule ids, sections, numbers, local clock), so
 * the file reads the same whoever downloads it.
 */
export const COMPLIANCE_CSV_COLUMNS = [
  'employee', 'row', 'rule', 'section', 'severity', 'from', 'to', 'manual_override',
  'actual_hours', 'required_hours', 'detail_start', 'detail_end',
] as const;

/** RFC 4180 §2.6/2.7. Everything else is written bare, so the file stays readable. */
const field = (value: string): string => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/** `YYYY-MM-DD HH:MM` in the tenant's zone. */
function localStamp(at: Date, timeZone: string): string {
  const { date, minutes } = localParts(at, timeZone);
  return `${date} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const num = (value: number | null) => (value === null ? '' : String(value));

/** The actual figure, the required one and the instants each finding's sentence is built from. */
function figures(detail: ComplianceDetail, timeZone: string): [string, string, string, string] {
  const stamp = (at: Date) => localStamp(at, timeZone);
  switch (detail.kind) {
    case 'daily_rest':
    case 'minor_rest':
      return [num(detail.restHours), num(detail.requiredHours), stamp(detail.restFrom), stamp(detail.restTo)];
    case 'weekly_rest':
      return [num(detail.restHours), num(detail.requiredHours), stamp(detail.windowFrom), stamp(detail.windowTo)];
    case 'max_hours':
      return [num(detail.hours), num(detail.capHours), stamp(detail.windowFrom), stamp(detail.windowTo)];
    case 'overlap':
      return ['', '', stamp(detail.otherFrom), stamp(detail.otherTo)];
    case 'minor_night':
      return ['', '', stamp(detail.shiftFrom), stamp(detail.shiftTo)];
    case 'minor_daily':
      return [num(detail.hours), num(detail.capHours), detail.date, detail.date];
    case 'minor_weekly':
      return [num(detail.hours), num(detail.capHours), stamp(detail.windowFrom), stamp(detail.windowTo)];
    case 'minor_bracket':
      return ['', '', stamp(detail.shiftFrom), stamp(detail.shiftTo)];
    case 'night_work':
      return [num(detail.hours), num(detail.capHours), stamp(detail.windowFrom), stamp(detail.windowTo)];
    case 'breaks':
      return [num(round(detail.shortestMinutes / 60)), num(round(detail.requiredMinutes / 60)), stamp(detail.firstFrom), stamp(detail.lastTo)];
  }
}

/** ASCII slug for a filename; an Estonian location name keeps its letters minus the diacritics. */
const slug = (value: string) =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'location';

export function complianceCsv({ period, timeZone, employees, report }: PeriodCompliance): { csv: string; filename: string } {
  const name = (id: string) => employees[id] ?? erasedPersonLabel();
  const records = [
    ...report.findings.map((f) => [
      name(f.employeeId), 'finding', f.rule, f.section, f.severity, f.from, f.to, f.isManualOverride ? 'yes' : 'no',
      ...figures(f.detail, timeZone),
    ]),
    ...report.totals.flatMap((t) => [
      [name(t.employeeId), 'total', 'period_hours', '', '', period.startDate, period.endDate, '', num(t.periodHours), '', '', ''],
      [
        name(t.employeeId), 'total', 'accounting_period_hours', RULE_SECTIONS.max_hours, '',
        report.accountingWindow.from, report.accountingWindow.to, '', num(t.accountingHours), num(t.capHours), '', '',
      ],
    ]),
  ];
  const csv = [COMPLIANCE_CSV_COLUMNS.join(','), ...records.map((r) => r.map(field).join(',')), ''].join(CRLF);
  return { csv, filename: `staatus-compliance-${slug(period.locationName)}-${period.startDate}-${period.endDate}.csv` };
}
