import { and, eq } from 'drizzle-orm';
import { business, employee } from '../../../../db/schema';
import type { ImportPay, ImportPayTermsStore } from '../../../../lib/people/import';
import { entryInForce, loadRates, tenantToday, writeRate } from './rates';

// The pay terms side of the team import and the people table (ADR 0038): the
// rates and the agreed hours stay payroll's, and the import reads and writes
// them only through this, as the Pay rates form does.

export const importPayTerms: ImportPayTermsStore = {
  /** Everyone's own pay in force today and their agreed hours. */
  async load(tx, businessId) {
    const rates = await loadRates(tx, businessId);
    const today = await tenantToday(tx, businessId);
    const hours = await tx.select({ id: employee.id, agreed: employee.contractWeeklyHours }).from(employee).where(eq(employee.businessId, businessId));
    const agreedOf = new Map(hours.map((row) => [row.id, row.agreed === null ? null : Number(row.agreed)]));
    return (employeeId) => {
      const own = entryInForce(rates, { employeeId, roleId: null }, today);
      const pay: ImportPay | null = own?.rate ? { rate: own.rate, per: own.per ?? 'hour' } : null;
      return { pay, agreedHours: agreedOf.get(employeeId) ?? null };
    };
  },
  /** A rate dated today, as the form's default; the hours on the record, share-locked against a basis switch like the form's write. */
  async write(tx, businessId, employeeId, terms) {
    if (terms.pay !== undefined) {
      const written = await writeRate(tx, businessId, {
        employeeId, roleId: null, rate: terms.pay?.rate ?? null, per: terms.pay?.per ?? 'hour', from: await tenantToday(tx, businessId),
      });
      if ('error' in written) throw new Error(`employee_import_${written.error}`);
    }
    if (terms.agreedHours !== undefined) {
      await tx.select({ id: business.id }).from(business).where(eq(business.id, businessId)).for('share');
      await tx.update(employee).set({ contractWeeklyHours: terms.agreedHours === null ? null : String(terms.agreedHours) })
        .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));
    }
  },
};
