import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../../../db/client';
import { business, employee, employeeTaxProfile, netPaySetting } from '../../../../../db/schema';
import type { Tx } from '../../../../../db/tx';
import { uuidPattern } from '../../../../../lib/people/input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../../access';
import type { PayrollExport } from '../export';
import { engineFor } from './index';
import type { Estimate } from './types';

// The owner's net pay ESTIMATE (ADR 0034): the switch, the per-employee tax
// profiles and the estimate for one exported period. Owner-only through
// scheduling's gate, like the pay terms; no manager, dashboard or employee
// read touches either table (tests/guards/module-boundaries.test.ts).

type NetPayError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'not_found' | 'erased' | 'jurisdiction_unsupported';

export type TaxProfiles = {
  enabled: boolean;
  jurisdiction: string;
  /** False when Staatus has no engine for the business's jurisdiction; nothing can be estimated. */
  supported: boolean;
  employees: { employeeId: string; name: string; profile: unknown }[];
};

/** Why a row or a whole period has no estimate. The page and the file say which. */
export type NetPayUnavailable = 'period_not_month' | 'tax_year_unknown' | 'jurisdiction_unsupported';

export type NetPayRow = { employeeId: string; estimate: Estimate } | { employeeId: string; missing: 'no_profile' | 'no_rate' };

export type NetPayEstimates =
  | { status: 'off' }
  | { status: 'unavailable'; reason: NetPayUnavailable }
  | { status: 'on'; lineCodes: readonly string[]; rows: NetPayRow[] };

async function jurisdictionOf(tx: Tx, businessId: string): Promise<string> {
  const [row] = await tx.select({ jurisdiction: business.jurisdiction }).from(business).where(eq(business.id, businessId));
  return row?.jurisdiction ?? '';
}

async function enabledFor(tx: Tx, businessId: string): Promise<boolean> {
  const [row] = await tx.select({ enabled: netPaySetting.enabled }).from(netPaySetting).where(eq(netPaySetting.businessId, businessId));
  return row?.enabled ?? false;
}

export async function listTaxProfiles(request: OwnerRequest): Promise<TaxProfiles | { error: NetPayError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const jurisdiction = await jurisdictionOf(tx, access.businessId);
    const rows = await tx.select({
      employeeId: employee.id, firstName: employee.firstName, lastName: employee.lastName,
      profileJurisdiction: employeeTaxProfile.jurisdiction, settings: employeeTaxProfile.settings,
    }).from(employee)
      .leftJoin(employeeTaxProfile, and(eq(employeeTaxProfile.employeeId, employee.id), eq(employeeTaxProfile.businessId, employee.businessId)))
      .where(and(eq(employee.businessId, access.businessId), isNull(employee.erasedAt)))
      .orderBy(asc(employee.firstName), asc(employee.lastName), asc(employee.id));
    return {
      enabled: await enabledFor(tx, access.businessId),
      jurisdiction,
      supported: engineFor(jurisdiction) !== null,
      employees: rows.map((row) => ({
        employeeId: row.employeeId, name: `${row.firstName} ${row.lastName}`,
        // A profile written under another jurisdiction is not this one's.
        profile: row.profileJurisdiction === jurisdiction ? row.settings : null,
      })),
    };
  });
}

const switchInput = z.object({ enabled: z.boolean() }).strict();

export async function setNetPayEnabled(request: OwnerRequest, body: unknown): Promise<{ enabled: boolean } | { error: NetPayError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = switchInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const [saved] = await tx.insert(netPaySetting).values({ businessId: access.businessId, enabled: parsed.data.enabled })
      .onConflictDoUpdate({ target: netPaySetting.businessId, set: { enabled: parsed.data.enabled, updatedAt: new Date() } })
      .returning({ enabled: netPaySetting.enabled });
    return saved;
  });
}

const profileInput = z.object({ profile: z.unknown() }).strict();

/** `{ profile: null }` removes it: the employee is then shown as not estimated. */
export async function setTaxProfile(
  request: OwnerRequest,
  employeeId: string,
  body: unknown,
): Promise<{ employeeId: string; profile: unknown } | { error: NetPayError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };
  const parsed = profileInput.safeParse(body);
  if (!parsed.success || parsed.data.profile === undefined) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const jurisdiction = await jurisdictionOf(tx, access.businessId);
    const engine = engineFor(jurisdiction);
    if (!engine) return { error: 'jurisdiction_unsupported' as const };
    const settings = parsed.data.profile === null ? null : engine.profile.safeParse(parsed.data.profile);
    if (settings && !settings.success) return { error: 'invalid_request' as const };

    // Locked like `ownsEmployee`: the erasure updates this row before it deletes
    // the profile, so a save either commits first and loses its row to the
    // erasure, or waits for it and reads `erasedAt`.
    const [person] = await tx.select({ erasedAt: employee.erasedAt }).from(employee)
      .where(and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId)))
      .for('update');
    if (!person) return { error: 'not_found' as const };
    if (person.erasedAt) return { error: 'erased' as const };

    const key = and(eq(employeeTaxProfile.businessId, access.businessId), eq(employeeTaxProfile.employeeId, employeeId));
    if (!settings) {
      await tx.delete(employeeTaxProfile).where(key);
      return { employeeId, profile: null };
    }
    await tx.insert(employeeTaxProfile).values({ businessId: access.businessId, employeeId, jurisdiction, settings: settings.data })
      .onConflictDoUpdate({
        target: [employeeTaxProfile.businessId, employeeTaxProfile.employeeId],
        set: { jurisdiction, settings: settings.data, updatedAt: new Date() },
      });
    return { employeeId, profile: settings.data };
  });
}

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

/**
 * The estimate for every row of one exported period. Monthly allowances and
 * the minimum social-tax base are monthly, so a period that is not exactly one
 * calendar month is refused rather than prorated (ADR 0034). The year is the
 * period's; wages paid in the following January are taxed under January's
 * rules, which the estimate does not follow.
 */
export async function getNetPayEstimates(request: OwnerRequest, data: PayrollExport): Promise<NetPayEstimates | { error: NetPayError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx): Promise<NetPayEstimates> => {
    if (!await enabledFor(tx, access.businessId)) return { status: 'off' };
    const jurisdiction = await jurisdictionOf(tx, access.businessId);
    const engine = engineFor(jurisdiction);
    if (!engine) return { status: 'unavailable', reason: 'jurisdiction_unsupported' };
    const { from, to } = data.period;
    if (!from.endsWith('-01') || to !== lastDay(from)) return { status: 'unavailable', reason: 'period_not_month' };
    const year = Number(from.slice(0, 4));
    if (!engine.years.includes(year)) return { status: 'unavailable', reason: 'tax_year_unknown' };

    const ids = data.rows.map((row) => row.employeeId);
    const profiles = ids.length === 0 ? [] : await tx.select({ employeeId: employeeTaxProfile.employeeId, settings: employeeTaxProfile.settings })
      .from(employeeTaxProfile)
      .where(and(
        eq(employeeTaxProfile.businessId, access.businessId),
        eq(employeeTaxProfile.jurisdiction, jurisdiction),
        inArray(employeeTaxProfile.employeeId, ids),
      ));

    const rows: NetPayRow[] = [];
    for (const row of data.rows) {
      if (!row.pay) {
        rows.push({ employeeId: row.employeeId, missing: 'no_rate' });
        continue;
      }
      // A stored profile the schema no longer accepts is treated as absent, never repaired with defaults.
      const profile = engine.profile.safeParse(profiles.find((p) => p.employeeId === row.employeeId)?.settings);
      if (!profile.success) {
        rows.push({ employeeId: row.employeeId, missing: 'no_profile' });
        continue;
      }
      const estimate = engine.calculate({
        grossCents: row.pay.grossCents, minutes: row.totalMinutes, year, profile: profile.data, business: null,
      });
      if ('error' in estimate) return { status: 'unavailable', reason: estimate.error };
      rows.push({ employeeId: row.employeeId, estimate });
    }
    return { status: 'on', lineCodes: engine.lineCodes, rows };
  });
}
