// Pure: the people forms (client components) import the values from here.

/**
 * Whether a business counts its people's hours limits a week or a calendar
 * month (ADR 0045). `employee.min_weekly_hours`, `max_weekly_hours` and
 * `desired_weekly_hours` hold the figure in this basis; every rule still
 * judges hours a week, so a monthly figure is turned into one by `perWeek`.
 */
export const HOURS_BASES = ['week', 'month'] as const;
export type HoursBasis = (typeof HOURS_BASES)[number];

export const isHoursBasis = (value: unknown): value is HoursBasis =>
  typeof value === 'string' && (HOURS_BASES as readonly string[]).includes(value);

/** The stored column as a basis; the CHECK allows nothing else, so anything else reads as the default. */
export const hoursBasisOf = (value: unknown): HoursBasis => (value === 'month' ? 'month' : 'week');

// Estonian ECA §46: 48 h averaged, 52 h in any one week with agreement. The
// form mirrors the cap so the message names the field instead of the request.
export const MAX_WEEKLY_HOURS = 52;
/** The weekly ceiling over an average month, rounded down. */
export const MAX_MONTHLY_HOURS = 225;

/** The highest limit an owner may enter in this basis. */
export const maxHours = (basis: HoursBasis) => (basis === 'week' ? MAX_WEEKLY_HOURS : MAX_MONTHLY_HOURS);

/**
 * Agreed working time (payroll's overtime threshold, payroll.md §2): full time is 40 h a week (TLS §43), and that over an average
 * month in half hours, 173.5, fits under the monthly ceiling.
 */
export const maxContractHours = (basis: HoursBasis) => (basis === 'week' ? 40 : 174);

/** An average calendar month in weeks; what a monthly limit spans outside a calendar-month window. */
export const AVERAGE_MONTH_WEEKS = 52 / 12;

/**
 * A stored limit as hours a week. `monthWeeks` is how many weeks the month
 * spans: the accounting window's own length where that window is a calendar
 * month, so a 160 h month caps the window at exactly 160 h in February and in
 * a 31-day month alike; an average month anywhere else.
 */
export function perWeek(value: number | null, basis: HoursBasis, monthWeeks = AVERAGE_MONTH_WEEKS): number | null {
  return value === null || basis === 'week' ? value : value / monthWeeks;
}
