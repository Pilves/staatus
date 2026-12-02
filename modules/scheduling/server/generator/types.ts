import type { PairRule } from '../../rules/pairing';
import type { JurisdictionRules } from '../../rules/jurisdiction';
import type { Interval } from '../../rules/interval';
import type { ExceptionRow, TemplateRow } from '../../rules/availability';
import type { HistoryPattern, SchedulingPreference } from '../../rules/preference';
import type { HoursBasis } from '@/lib/people/hours-basis';

export type ShiftRow = {
  id: string;
  locationId: string;
  roleId: string;
  start: Date;
  end: Date;
  /** The generator never reassigns these (§3.2, §3.4). */
  isManualOverride: boolean;
  /** Existing assignment, kept only for manual-override shifts. */
  assignedEmployeeId: string | null;
  /** Planned unpaid break; the hours rules leave it out (ADR 0059). */
  breakMinutes?: number;
};

export type EmployeeRow = {
  id: string;
  isMinor: boolean;
  /** Decides which minors bracket applies (§3.3 "Minors"). */
  compulsoryEducation: boolean;
  dateOfBirth: string | null;
  /**
   * Hard limit, per week, extended over the accounting period (§3.3). A
   * monthly business's figure arrives already divided by `monthWeeks`, as do
   * the two below (ADR 0045).
   */
  maxWeeklyHours: number | null;
  /** Calendar-month approvals, read with the same tenant snapshot as the cap. */
  hoursAllowances?: import('../../rules/max-hours').HoursAllowance[];
  /** The owner's scheduling target; bounds the wish below (§3.3). */
  minWeeklyHours: number | null;
  /** Hours a week the employee would like; soft, step 7 only (ADR 0019). */
  desiredWeeklyHours: number | null;
  /** TLS §52(2) summed-working-time contract flag (§3.3, `rules/weekly-rest.ts`). */
  summedWorkingTime: boolean;
  locationIds: string[];
  roleIds: string[];
  templates: TemplateRow[];
  exceptions: ExceptionRow[];
  /** Soft shaping preference the employee set in the portal (ADR 0017). */
  schedulingPreference: SchedulingPreference;
  /** When their leaving takes effect, if they are marked as left (ADR 0061). */
  leftAt?: Date | null;
};

/** An interval an employee already works — any period, any location. */
export type WorkedInterval = Interval & { employeeId: string; shiftId: string; locationId?: string };

/** Everything `runGenerator` needs; produced by `load.ts`, nothing else. */
export type Snapshot = {
  rules: JurisdictionRules;
  timeZone: string;
  /** Window calendar days / 7; calendar months include a fractional week. */
  accountingPeriodWeeks: number;
  /** The business's hours basis; the employees' limits are weekly whatever it is. */
  hoursBasis: HoursBasis;
  /** Weeks one month of a monthly limit spans in this window (`perWeek`). */
  monthWeeks: number;
  /** The location's full accounting window (§3.3 "Working hours"). */
  accountingWindow: Interval;
  shifts: ShiftRow[];
  employees: EmployeeRow[];
  /**
   * Assignments already in force inside the load window: the current version
   * of every other period (drafts too, ADR 0050), plus this period's own
   * shifts: all of them when it is published, only its manual overrides when it
   * is a draft. Non-override assignments of this draft are excluded — the run
   * replaces them.
   */
  worked: WorkedInterval[];
  /**
   * The rhythm each employee actually lived in the `HISTORY_WEEKS` before this
   * period: published, non-superseded shifts only, because neither a draft nor
   * a replaced version is a schedule anybody ever worked (ADR 0017).
   */
  history: HistoryPattern[];
  pairRules?: PairRule[];
};

/** Why nobody could take a shift — counts per §3.4 filter, never omitted. */
export type UnfilledReasons = {
  eligibility: number;
  availability: number;
  minor: number;
  dailyRest: number;
  weeklyRest: number;
  nightWork: number;
  maxHours: number;
};

/**
 * A shift the run left without an employee. Review shows these first (§3.1
 * step 3), so nothing that lacks an employee may be omitted here — including a
 * manual-override shift a manager created and never filled, which no filter
 * rejected and which `reasons` therefore reports as all zero.
 */
type UnfilledShift = {
  shiftId: string;
  /** True when the run did not consider the shift because §3.2 protects it. */
  isManualOverride: boolean;
  reasons: UnfilledReasons;
};

export type GeneratorResult = {
  assignments: { shiftId: string; employeeId: string }[];
  unfilled: UnfilledShift[];
};

/**
 * Why a run could not start or finish. Frozen alongside `GeneratorResult`:
 * every caller (the generate route, the review screen)
 * branches on this union and nothing else.
 *
 * - `period_not_found` — no such period for this business.
 * - `generation_in_progress` — another run holds the claim (§3.4).
 * - `accounting_window_too_short` — the location's `accounting_period_weeks`
 *   does not span the period being generated, so the hours filter could not
 *   see the period's early shifts. A configuration error, not a schedule one.
 * - `unknown_jurisdiction` — the business's jurisdiction has no labour-law
 *   rule set, so there is nothing to check a schedule against (ADR 0033).
 */
export type GenerateScheduleError =
  | 'module_disabled'
  | 'subscription_required'
  | 'generation_in_progress'
  | 'period_not_found'
  | 'accounting_window_too_short'
  | 'unknown_jurisdiction';

export type GenerateScheduleResult =
  | ({ error: null } & GeneratorResult)
  | { error: GenerateScheduleError };
