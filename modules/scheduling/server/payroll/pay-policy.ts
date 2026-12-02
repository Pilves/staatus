import { eq } from 'drizzle-orm';
import { hoursBasisOf, type HoursBasis } from '@/lib/people/hours-basis';
import { z } from 'zod';
import { withTenantContext } from '../../../../db/client';
import { business, payPolicy } from '../../../../db/schema';
import type { Tx } from '../../../../db/tx';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../access';
import { holidayCalendar, holidayKeys } from './holidays';
import type { PayRules } from './hours';

// A business's pay policy (ADR 0035, payroll.md §3c.3): the supplement
// percentages, the night window they apply to and the public holidays that
// count. Owner-only, like the pay terms (§3c.2). Without a saved row the
// jurisdiction's defaults apply; a row saved under another jurisdiction is
// ignored, so switching a business to another country's law never carries
// the old country's figures across.

export type PayPolicySettings = {
  /** Percent of the hourly rate with at most two decimals, as stored: `25.00`. */
  nightPercent: string;
  holidayPercent: string;
  overtimePercent: string;
  /** Local minutes after midnight; start after end means across midnight. */
  nightStartMinute: number;
  nightEndMinute: number;
  /** Holiday keys (`holidays.ts`) that earn no supplement and are ordinary working days. */
  excludedHolidays: string[];
};

/**
 * Defaults per jurisdiction. A jurisdiction without an entry has no payroll:
 * its export is refused rather than paid on another country's figures.
 */
export const DEFAULT_PAY_POLICY: Record<string, PayPolicySettings> = {
  // Töölepingu seadus: night work 22:00–06:00 paid 1.25× (§ 99, night time
  // § 45(2)), work on a public holiday 2× (§ 45), overtime 1.5× (§ 44), each
  // "unless agreed otherwise" (verify with an accountant). Exactly the
  // constants payroll used before the policy existed.
  ET: {
    nightPercent: '25.00', holidayPercent: '100.00', overtimePercent: '50.00',
    nightStartMinute: 22 * 60, nightEndMinute: 6 * 60, excludedHolidays: [],
  },
  // The Netherlands: no statutory night, holiday or overtime supplement —
  // the Arbeidstijdenwet sets none and toeslagen come from the CAO or the
  // employment contract — so every percentage starts at 0 and the owner sets
  // them. The window is the Arbeidstijdenwet's night (art. 1:7 lid 1 d,
  // 00:00–06:00) only as a starting point; a CAO defines its own.
  NL: {
    nightPercent: '0.00', holidayPercent: '0.00', overtimePercent: '0.00',
    nightStartMinute: 0, nightEndMinute: 6 * 60, excludedHolidays: [],
  },
};

export type PayPolicyView = {
  jurisdiction: string;
  policy: PayPolicySettings;
  /** True while nothing is saved for this jurisdiction and the defaults apply. */
  isDefault: boolean;
  /** Every holiday key the jurisdiction has, for the form. */
  holidays: string[];
};

type PayPolicyError = OwnerAccessError | 'invalid_request' | 'unsupported_jurisdiction';

/** `12.5` is 1250 hundredths; the column holds at most two decimals. */
const hundredths = (percent: string) => Math.round(Number(percent) * 100);

/** What the payroll arithmetic reads from a policy; null when the jurisdiction has no holiday table. */
export function payRules(jurisdiction: string, policy: PayPolicySettings, hoursBasis: HoursBasis): PayRules | null {
  const calendar = holidayCalendar(jurisdiction, policy.excludedHolidays);
  if (!calendar) return null;
  return {
    calendar,
    night: { startMinute: policy.nightStartMinute, endMinute: policy.nightEndMinute },
    supplements: {
      night: hundredths(policy.nightPercent),
      holiday: hundredths(policy.holidayPercent),
      overtime: hundredths(policy.overtimePercent),
    },
    hoursBasis,
  };
}

/** The policy in force for this business, or null when its jurisdiction has no payroll. */
export async function loadPayPolicy(tx: Tx, businessId: string): Promise<
  { jurisdiction: string; policy: PayPolicySettings; isDefault: boolean; rules: PayRules } | null
> {
  const [row] = await tx.select({
    jurisdiction: business.jurisdiction,
    hoursBasis: business.hoursBasis,
    saved: {
      jurisdiction: payPolicy.jurisdiction,
      nightPercent: payPolicy.nightPercent, holidayPercent: payPolicy.holidayPercent, overtimePercent: payPolicy.overtimePercent,
      nightStartMinute: payPolicy.nightStartMinute, nightEndMinute: payPolicy.nightEndMinute,
      excludedHolidays: payPolicy.excludedHolidays,
    },
  }).from(business)
    .leftJoin(payPolicy, eq(payPolicy.businessId, business.id))
    .where(eq(business.id, businessId));
  if (!row || !Object.hasOwn(DEFAULT_PAY_POLICY, row.jurisdiction)) return null;
  const { jurisdiction: savedUnder, ...saved } = row.saved ?? { jurisdiction: null };
  const isDefault = savedUnder !== row.jurisdiction;
  const policy = isDefault ? DEFAULT_PAY_POLICY[row.jurisdiction] : saved as PayPolicySettings;
  const rules = payRules(row.jurisdiction, policy, hoursBasisOf(row.hoursBasis));
  return rules && { jurisdiction: row.jurisdiction, policy, isDefault, rules };
}

export async function getPayPolicy(request: OwnerRequest): Promise<PayPolicyView | { error: PayPolicyError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const loaded = await loadPayPolicy(tx, access.businessId);
    if (!loaded) return { error: 'unsupported_jurisdiction' as const };
    const { jurisdiction, policy, isDefault } = loaded;
    return { jurisdiction, policy, isDefault, holidays: holidayKeys(jurisdiction) };
  });
}

/** A comma is accepted because an Estonian keyboard types one. */
const percent = z.string().trim().regex(/^\d{1,3}([.,]\d{1,2})?$/).transform((value) => value.replace(',', '.'));
const minute = z.number().int().min(0).max(1439);
const input = z.object({
  nightPercent: percent,
  holidayPercent: percent,
  overtimePercent: percent,
  nightStartMinute: minute,
  nightEndMinute: minute,
  excludedHolidays: z.array(z.string()).max(50),
}).strict().refine((value) => value.nightStartMinute !== value.nightEndMinute);

/** Saves the whole policy under the business's current jurisdiction. */
export async function setPayPolicy(request: OwnerRequest, body: unknown): Promise<PayPolicyView | { error: PayPolicyError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx): Promise<PayPolicyView | { error: PayPolicyError }> => {
    const [row] = await tx.select({ jurisdiction: business.jurisdiction }).from(business).where(eq(business.id, access.businessId));
    const jurisdiction = row?.jurisdiction ?? '';
    if (!Object.hasOwn(DEFAULT_PAY_POLICY, jurisdiction)) return { error: 'unsupported_jurisdiction' };
    const holidays = holidayKeys(jurisdiction);
    const excludedHolidays = [...new Set(parsed.data.excludedHolidays)];
    if (excludedHolidays.some((key) => !holidays.includes(key))) return { error: 'invalid_request' };
    const policy: PayPolicySettings = { ...parsed.data, excludedHolidays };
    const values = { ...policy, jurisdiction, updatedAt: new Date() };
    await tx.insert(payPolicy).values({ businessId: access.businessId, ...values })
      .onConflictDoUpdate({ target: payPolicy.businessId, set: values });
    const saved = await loadPayPolicy(tx, access.businessId);
    return { jurisdiction, policy: saved!.policy, isDefault: false, holidays };
  });
}
