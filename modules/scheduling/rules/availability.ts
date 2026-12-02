import { type Interval, covers, merge, subtract } from './interval';
import { fromLocal, localDates, localParts } from './zoned';
import { addDays } from '../../../lib/dates';

export type AvailabilityKind = 'hard' | 'soft';

/** `scheduling.availability_template`, times as minutes past local midnight. */
export type TemplateRow = {
  /** ISO-8601 weekday, 1 = Monday … 7 = Sunday. */
  weekday: number;
  startMinutes: number;
  /** `<= startMinutes` means the window runs past midnight into the next day. */
  endMinutes: number;
  kind: AvailabilityKind;
};

/**
 * `scheduling.availability_exception` — overrides the template for one date.
 * Approved leave arrives here too: approval creates an exception, and the
 * generator treats approved leave as hard unavailability (§3.2, §3.3).
 */
export type ExceptionRow = {
  /** `YYYY-MM-DD` local date. */
  date: string;
  /** false = unavailable, true = available (see schema comment). */
  isAvailable: boolean;
  /** Both null = the whole day. */
  startMinutes: number | null;
  endMinutes: number | null;
  kind: AvailabilityKind;
};

const DAY_MINUTES = 1440;

function toInterval(
  date: string,
  startMinutes: number,
  endMinutes: number,
  timeZone: string,
): Interval {
  // A window that ends at or before it starts crosses midnight.
  const end = endMinutes <= startMinutes ? endMinutes + DAY_MINUTES : endMinutes;
  return {
    start: fromLocal(date, startMinutes, timeZone),
    end: fromLocal(date, end, timeZone),
  };
}

const wholeDay = (date: string, timeZone: string): Interval =>
  toInterval(date, 0, DAY_MINUTES, timeZone);

/**
 * Windows of one `kind` on one local date: date-specific exceptions replace the
 * weekly template for that date, then blocking exceptions are subtracted.
 *
 * An employee with no template rows of this kind at all is unconstrained by the
 * template — a business that has not configured availability yet must still be
 * schedulable. An employee who has template rows is available only inside them.
 */
export function availabilityWindows(
  date: string,
  templates: TemplateRow[],
  exceptions: ExceptionRow[],
  kind: AvailabilityKind,
  timeZone: string,
  unconstrainedWithoutTemplate = true,
): Interval[] {
  const ofKind = templates.filter((t) => t.kind === kind);
  const dayExceptions = exceptions.filter((e) => e.date === date && e.kind === kind);
  const opening = dayExceptions.filter((e) => e.isAvailable);
  const blocking = dayExceptions.filter((e) => !e.isAvailable);
  const next = addDays(date, 1);

  let base: Interval[];
  if (opening.length > 0) {
    base = opening.map((e) =>
      e.startMinutes === null || e.endMinutes === null
        ? wholeDay(date, timeZone)
        : toInterval(date, e.startMinutes, e.endMinutes, timeZone),
    );
  } else if (ofKind.length === 0 && unconstrainedWithoutTemplate) {
    base = [wholeDay(date, timeZone)];
  } else {
    const weekday = localParts(fromLocal(date, 12 * 60, timeZone), timeZone).weekday;
    base = ofKind
      .filter((t) => t.weekday === weekday)
      .map((t) => toInterval(date, t.startMinutes, t.endMinutes, timeZone));
    // A next-date opening replaces that date's weekly availability, including
    // spillover from this date. Its own availabilityWindows call supplies the
    // replacement hours. Explicit date-opening versus date-opening precedence
    // is unchanged: this clipping applies only to the weekly-derived base.
    if (exceptions.some((e) => e.date === next && e.kind === kind && e.isAvailable)) {
      base = subtract(base, [wholeDay(next, timeZone)]);
    }
  }

  // An overnight window opened on `date` extends into the next calendar day.
  // Blocking exceptions on that next day must cut the portion that falls there.
  const blockingNext = exceptions.filter((e) => e.date === next && e.kind === kind && !e.isAvailable);

  // A blocking window opened yesterday can continue into today's base,
  // including a date-specific opening. Whole-day and daytime blocks have no
  // intersection with today's windows; their half-open ends do not leak.
  const previous = addDays(date, -1);
  const blockingPrevious = exceptions.filter((e) => e.date === previous && e.kind === kind && !e.isAvailable);

  return subtract(
    base,
    [
      ...blocking.map((e) =>
        e.startMinutes === null || e.endMinutes === null
          ? wholeDay(date, timeZone)
          : toInterval(date, e.startMinutes, e.endMinutes, timeZone),
      ),
      ...blockingPrevious.map((e) =>
        e.startMinutes === null || e.endMinutes === null
          ? wholeDay(previous, timeZone)
          : toInterval(previous, e.startMinutes, e.endMinutes, timeZone),
      ),
      ...blockingNext.map((e) =>
        e.startMinutes === null || e.endMinutes === null
          ? wholeDay(next, timeZone)
          : toInterval(next, e.startMinutes, e.endMinutes, timeZone),
      ),
    ],
  );
}

/** Union of one kind's windows over every local date the shift touches. */
function windowsFor(
  shift: Interval,
  templates: TemplateRow[],
  exceptions: ExceptionRow[],
  kind: AvailabilityKind,
  timeZone: string,
  unconstrainedWithoutTemplate = true,
): Interval[] {
  // The preceding local date can open an overnight window covering this shift.
  // Subtracting 24 elapsed hours can miss that date on a 25-hour fall-back day.
  const dates = localDates(
    fromLocal(localParts(shift.start, timeZone).date, -DAY_MINUTES, timeZone),
    shift.end,
    timeZone,
  );
  return merge(
    dates.flatMap((d) => availabilityWindows(d, templates, exceptions, kind, timeZone, unconstrainedWithoutTemplate)),
  );
}

/**
 * §3.4 filter 2: the shift must be covered end to end by hard availability.
 * Partial cover is not availability — a barista free until 16:00 cannot take a
 * shift that runs to 18:00.
 */
export function isHardAvailable(
  shift: Interval,
  templates: TemplateRow[],
  exceptions: ExceptionRow[],
  timeZone: string,
): boolean {
  return covers(windowsFor(shift, templates, exceptions, 'hard', timeZone), shift);
}

/**
 * §3.4 step 7 tie-break. `soft` is scored, never enforced in v1 (§3.2
 * "Availability"): 1 when the shift falls entirely inside a soft window.
 * An employee with no soft rows scores 0, so declared preferences win ties.
 */
export function softAvailabilityScore(
  shift: Interval,
  templates: TemplateRow[],
  exceptions: ExceptionRow[],
  timeZone: string,
): number {
  const hasSoft =
    templates.some((t) => t.kind === 'soft') || exceptions.some((e) => e.kind === 'soft');
  if (!hasSoft) return 0;
  return covers(windowsFor(shift, templates, exceptions, 'soft', timeZone), shift) ? 1 : 0;
}

/**
 * Whether the employee said they can work this shift (ADR 0058): it lies wholly
 * inside their soft availability, which carries "want to work" weekdays
 * (ADR 0053), or inside their date-specific available exceptions. Hard
 * availability is no such statement: someone with no template is hard
 * available at every hour.
 */
export function saidAvailable(
  shift: Interval,
  templates: TemplateRow[],
  exceptions: ExceptionRow[],
  timeZone: string,
): boolean {
  // No template means unconstrained for scheduling, but it is not consent.
  // Blockers of either kind cut declared windows, including overnight ones.
  const blockers = exceptions.filter((e) => !e.isAvailable).map((e) => ({ ...e, kind: 'soft' as const }));
  const softOpenings = exceptions.filter((e) => e.isAvailable && e.kind === 'soft');
  if (covers(windowsFor(shift, templates, [...blockers, ...softOpenings], 'soft', timeZone, false), shift)) return true;
  const openings = exceptions.filter((e) => e.isAvailable).map((e) => ({ ...e, kind: 'soft' as const }));
  return covers(windowsFor(shift, [], [...blockers, ...openings], 'soft', timeZone, false), shift);
}
