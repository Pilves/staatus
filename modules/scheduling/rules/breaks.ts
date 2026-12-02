import { type Interval, hours } from './interval';
import type { BreakRules } from './jurisdiction';

/**
 * TLS § 47 against one shift (ADR 0059): more than six hours of
 * working time and a planned unpaid break shorter than 30 minutes. Working
 * time is the shift less its break, as every hours rule reads it.
 *
 * A paid break is planned as 0 (owner decision 2026-10-27), so a shift that
 * comes up here may still have its break, paid; the report names it as a
 * warning for the manager to confirm, never as a breach it cannot prove.
 */
export const breakTooShort = (shift: Interval, rules: BreakRules): boolean =>
  hours(shift) * 60 > rules.afterMinutes && (shift.breakMinutes ?? 0) < rules.minMinutes;
