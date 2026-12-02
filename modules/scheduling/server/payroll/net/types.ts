import type { ZodType } from 'zod';

// The contract every jurisdiction's engine meets (ADR 0034). Lines carry
// generic codes the UI and the file translate, so neither knows an Estonian or
// a Dutch tax by name.

export type Line = {
  code: string;
  payer: 'employer' | 'employee';
  baseCents: number;
  /** A fraction, 0.33; null for a line that is not one rate of a base (Dutch wage tax is a table). */
  rate: number | null;
  amountCents: number;
};

export type Estimate = { lines: Line[]; netCents: number; employerCostCents: number };

export type EstimateInput<Profile, Business> = {
  /** Gross for one calendar month, from the payroll export. */
  grossCents: number;
  /** Minutes worked in that month; Estonia ignores it, a Dutch pension franchise will not. */
  minutes: number;
  year: number;
  profile: Profile;
  /** Employer-level settings (a Dutch Whk rate, a pension fund); Estonia has none. */
  business: Business;
};

export type Engine<Profile, Business = null> = {
  /** Validates the per-employee settings stored for this jurisdiction. */
  profile: ZodType<Profile>;
  /** The tax years the rule table has a row for; any other year is `tax_year_unknown`. */
  years: readonly number[];
  /** The line codes in display order; the CSV columns follow them. */
  lineCodes: readonly string[];
  /** `tax_year_unknown` for a year the rule table has no row for, never last year's rates. */
  calculate(input: EstimateInput<Profile, Business>): Estimate | { error: 'tax_year_unknown' };
};
