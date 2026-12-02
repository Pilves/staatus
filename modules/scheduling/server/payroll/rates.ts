import { and, eq, isNotNull, max } from 'drizzle-orm';
import { payRate, payrollPeriod } from '../../../../db/schema';
import type { Tx } from '../../../../db/tx';
import { localParts } from '../../rules/zoned';
import { tenantTimeZone } from '../attendance-read';

// Dated hourly rates (payroll.md §3c.2, ADR 0044). A rate applies from a
// tenant-calendar day; work is paid at the rate in force on the day it
// starts, so a raise never reprices work already done. Three levels: the
// role's rate, a person's override for every role, a person's override for
// one role. A person's rate for every role can instead be a monthly salary
// (ADR 0046), which then covers all their work. Owner-only like the rest of
// payroll.

/** Euros an hour, or a monthly salary; absent is `hour`. */
export type RatePer = 'hour' | 'month';

/** One dated rate. A null `rate` ends the rate at that level from `from`. */
export type RateEntry = { employeeId: string | null; roleId: string | null; rate: string | null; per?: RatePer; from: string };

/** Which level an entry sets: a role, a person, or a person in one role. */
export type RateKey = { employeeId: string | null; roleId: string | null };

/** Every rate entry of the business, the book the pricing reads from. */
export async function loadRates(tx: Tx, businessId: string): Promise<RateEntry[]> {
  const rows = await tx.select({ employeeId: payRate.employeeId, roleId: payRate.roleId, rate: payRate.rate, per: payRate.per, from: payRate.effectiveFrom })
    .from(payRate).where(eq(payRate.businessId, businessId));
  return rows.map((row) => ({ ...row, per: row.per === 'month' ? 'month' : 'hour' }));
}

/** The entry at one level in force on `date` (`YYYY-MM-DD`): the latest on or before it, none before the first. */
export function entryInForce(entries: RateEntry[], key: RateKey, date: string): RateEntry | undefined {
  let found: RateEntry | undefined;
  for (const entry of entries) {
    if (entry.employeeId === key.employeeId && entry.roleId === key.roleId && entry.from <= date && (!found || entry.from > found.from)) found = entry;
  }
  return found;
}

/** The hourly rate at one level in force on `date`; none while that level holds a salary. */
export function rateInForce(entries: RateEntry[], key: RateKey, date: string): string | null {
  const found = entryInForce(entries, key, date);
  return found?.per === 'month' ? null : found?.rate ?? null;
}

/** The person's monthly salary in force on `date`, or null when they are paid by the hour. */
export function salaryInForce(entries: RateEntry[], employeeId: string, date: string): string | null {
  const found = entryInForce(entries, { employeeId, roleId: null }, date);
  return found?.per === 'month' ? found.rate : null;
}

/** The entries at one level dated after `date`, soonest first: what the page shows as "from …". */
export function upcoming(entries: RateEntry[], key: RateKey, date: string): { from: string; rate: string | null; per: RatePer }[] {
  return entries.filter((entry) => entry.employeeId === key.employeeId && entry.roleId === key.roleId && entry.from > date)
    .sort((a, b) => a.from.localeCompare(b.from)).map(({ from, rate, per }) => ({ from, rate, per: per ?? 'hour' }));
}

/** What one person's work in one role is paid on `date`: their override for that role, else for every role, else the role's rate, else none. */
export function effectiveRate(entries: RateEntry[], { employeeId, roleId, date }: { employeeId: string; roleId: string; date: string }): string | null {
  return rateInForce(entries, { employeeId, roleId }, date)
    ?? rateInForce(entries, { employeeId, roleId: null }, date)
    ?? rateInForce(entries, { employeeId: null, roleId }, date);
}

/**
 * Work clocked without a shift has no role: it is paid at the rate every role
 * the person holds resolves to on `date`, when they all agree, and is unpriced
 * when they differ or none has a rate. Someone with no role has only their own
 * override.
 */
export function agreedRate(entries: RateEntry[], employeeId: string, heldRoleIds: string[], date: string): string | null {
  const rates = heldRoleIds.length === 0
    ? [rateInForce(entries, { employeeId, roleId: null }, date)]
    : heldRoleIds.map((roleId) => effectiveRate(entries, { employeeId, roleId, date }));
  const distinct = new Set(rates.map((rate) => (rate === null ? null : Number(rate))));
  return distinct.size === 1 && !distinct.has(null) ? rates[0] : null;
}

/** Today on the tenant's calendar, the default day a new rate applies from. */
export async function tenantToday(tx: Tx, businessId: string): Promise<string> {
  return localParts(new Date(), await tenantTimeZone(tx, businessId)).date;
}

/**
 * Writes one rate entry; the same level and day again replaces the earlier
 * figure, so a typo is corrected in place. A day inside a closed payroll
 * period (ADR 0041) is refused: the period is paid, and a rate dated into it
 * would reprice it. Runs on the caller's tenant transaction.
 */
export async function writeRate(
  tx: Tx, businessId: string, entry: RateEntry,
): Promise<{ entry: RateEntry } | { error: 'period_closed' }> {
  const [closed] = await tx.select({ to: max(payrollPeriod.periodTo) }).from(payrollPeriod)
    .where(and(eq(payrollPeriod.businessId, businessId), isNotNull(payrollPeriod.closedAt)));
  if (closed?.to && entry.from <= closed.to) return { error: 'period_closed' };
  const per = entry.per ?? 'hour';
  const [saved] = await tx.insert(payRate).values({
    businessId, employeeId: entry.employeeId, roleId: entry.roleId, rate: entry.rate, per, effectiveFrom: entry.from,
  }).onConflictDoUpdate({
    target: [payRate.businessId, payRate.employeeId, payRate.roleId, payRate.effectiveFrom],
    set: { rate: entry.rate, per },
  }).returning({ employeeId: payRate.employeeId, roleId: payRate.roleId, rate: payRate.rate, from: payRate.effectiveFrom });
  return { entry: { ...saved, per } };
}
