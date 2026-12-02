import { z } from 'zod';
import type { Engine, Line } from './types';

// Estonian net pay and employer cost for one calendar month of wages (ADR 0034).
// An ESTIMATE: the payroll itself, the TSD return and the payment happen in the
// customer's accounting software.
//
// Each figure below was read in the statute or regulation it cites, in the
// consolidated text in force for 2026 (riigiteataja.ee), and cross-checked
// against Maksu- ja Tolliamet, "Maksumuudatused 2026. aastal"
// (https://www.emta.ee/uudised/maksumuudatused-2026). Every year needs its own
// row; a year without one is refused, never computed with last year's rates.

/** Rates in basis points (1 % = 100), amounts in cents. */
type YearRules = {
  /** Sotsiaalmaksuseadus § 7 lg 1: "Sotsiaalmaksu määr on 33 protsenti maksustatavalt summalt." */
  socialTaxBp: number;
  /**
   * Sotsiaalmaksuseadus § 2 lg 2 (at least the § 2¹ monthly rate) with the
   * rate from the year's state budget act.
   */
  socialTaxMonthlyMinimumCents: number;
  /** Töötuskindlustusmakse määrad (VV määrus, § 1 lg 1 and 2). */
  unemploymentEmployeeBp: number;
  unemploymentEmployerBp: number;
  /** Tulumaksuseadus § 4 lg 1: "Tulumaksu määr … on 22%." */
  incomeTaxBp: number;
  /** Tulumaksuseadus § 23 lg 1 (8400 €) and § 23⁵ lg 1 (9312 € at old-age pension age), a year. */
  allowanceYearCents: number;
  allowancePensionAgeYearCents: number;
};

export const ET_YEARS: Record<number, YearRules> = {
  2026: {
    // SMS RT I, 21.05.2026, 19, § 7 lg 1.
    socialTaxBp: 3300,
    // 2026. aasta riigieelarve seadus (RT I, 18.12.2025, 22) § 2 lõige 6:
    // "Sotsiaalmaksuseaduse § 2¹ alusel kehtestatav sotsiaalmaksu maksmise
    // aluseks olev kuumäär on 886 eurot."
    socialTaxMonthlyMinimumCents: 88_600,
    // "Kindlustatu ja tööandja töötuskindlustusmakse määrad aastatel 2026–2029"
    // (RT I, 30.09.2025, 3) § 1: 1,6 protsenti and 0,8 protsenti.
    unemploymentEmployeeBp: 160,
    unemploymentEmployerBp: 80,
    // TuMS RT I, 29.04.2026, 4, § 4 lg 1.
    incomeTaxBp: 2200,
    // TuMS § 23 lg 1 "maksuvaba tulu 8400 eurot"; § 23⁵ lg 1 "9312 eurot".
    // § 42 lg 1 allows at most a twelfth of it a month: 700 € and 776 €.
    allowanceYearCents: 840_000,
    allowancePensionAgeYearCents: 931_200,
  },
};

/** Euros with at most two decimals, a comma accepted, like the hourly rate. */
const euros = z.string().trim().regex(/^\d{1,6}([.,]\d{1,2})?$/).transform((value) => value.replace(',', '.'));

/**
 * The employee's own circumstances, as the owner records them. Nothing here is
 * guessed: an employee without a profile is not estimated at all.
 */
export const etProfile = z.object({
  /** Applied for the tax-free allowance with this employer (TuMS § 42 lg 1 and 2). */
  taxFreeAllowance: z.boolean(),
  /**
   * A smaller monthly amount than the statutory twelfth, when the employee
   * split it or, at pension age, the pension already uses part of it (TuMS
   * § 42 lg 1³). Null means the full twelfth. Capped at the twelfth.
   */
  allowanceMonthly: euros.nullable(),
  /** Reached old-age pension age: the larger allowance (TuMS § 23⁵). */
  pensionAge: z.boolean(),
  /** Kogumispensionide seadus § 9: 2 % unless 4 % or 6 % was chosen; 0 when not a member. */
  fundedPensionRate: z.union([z.literal(0), z.literal(2), z.literal(4), z.literal(6)]),
  /**
   * TKindlS § 42 lg 1 p 1: withheld until the end of the month the employee
   * reaches pension age, so the owner turns it off from the month after.
   */
  employeeUnemploymentInsurance: z.boolean(),
  /** TKindlS § 40 lg 1 p 1–2: paid for employees, including at pension age. */
  employerUnemploymentInsurance: z.boolean(),
  /** SMS § 2 lg 2 and 2¹: social tax on at least the monthly rate. */
  minimumSocialTaxBase: z.boolean(),
}).strict();

export type EtProfile = z.infer<typeof etProfile>;

/** Half up to the cent, in integers: `cents × bp / 10 000`. Every amount here is non-negative. */
const percent = (cents: number, bp: number) => Math.floor((cents * bp + 5_000) / 10_000);

export const LINE_CODES = [
  'social_tax', 'unemployment_employer', 'funded_pension', 'unemployment_employee', 'income_tax',
] as const;

export const et: Engine<EtProfile> = {
  profile: etProfile,
  years: Object.keys(ET_YEARS).map(Number),
  lineCodes: LINE_CODES,
  calculate({ grossCents, year, profile }) {
    const rules = ET_YEARS[year];
    if (!rules) return { error: 'tax_year_unknown' };

    const socialBase = profile.minimumSocialTaxBase ? Math.max(grossCents, rules.socialTaxMonthlyMinimumCents) : grossCents;
    const socialTax = percent(socialBase, rules.socialTaxBp);
    const employerUi = profile.employerUnemploymentInsurance ? percent(grossCents, rules.unemploymentEmployerBp) : 0;
    const pension = percent(grossCents, profile.fundedPensionRate * 100);
    const employeeUi = profile.employeeUnemploymentInsurance ? percent(grossCents, rules.unemploymentEmployeeBp) : 0;

    // TuMS § 42 lg 5 and 6: both are deducted before the allowance and the tax.
    const beforeAllowance = Math.max(0, grossCents - pension - employeeUi);
    const twelfth = Math.floor((profile.pensionAge ? rules.allowancePensionAgeYearCents : rules.allowanceYearCents) / 12);
    const allowance = !profile.taxFreeAllowance ? 0
      : Math.min(twelfth, profile.allowanceMonthly === null ? twelfth : Math.round(Number(profile.allowanceMonthly) * 100));
    const taxable = Math.max(0, beforeAllowance - Math.min(allowance, beforeAllowance));
    const incomeTax = percent(taxable, rules.incomeTaxBp);

    const lines: Line[] = [
      { code: 'social_tax', payer: 'employer', baseCents: socialBase, rate: rules.socialTaxBp / 10_000, amountCents: socialTax },
      { code: 'unemployment_employer', payer: 'employer', baseCents: grossCents, rate: profile.employerUnemploymentInsurance ? rules.unemploymentEmployerBp / 10_000 : 0, amountCents: employerUi },
      { code: 'funded_pension', payer: 'employee', baseCents: grossCents, rate: profile.fundedPensionRate / 100, amountCents: pension },
      { code: 'unemployment_employee', payer: 'employee', baseCents: grossCents, rate: profile.employeeUnemploymentInsurance ? rules.unemploymentEmployeeBp / 10_000 : 0, amountCents: employeeUi },
      { code: 'income_tax', payer: 'employee', baseCents: taxable, rate: rules.incomeTaxBp / 10_000, amountCents: incomeTax },
    ];
    const withheld = pension + employeeUi + incomeTax;
    return { lines, netCents: grossCents - withheld, employerCostCents: grossCents + socialTax + employerUi };
  },
};
