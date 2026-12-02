import { and, count, eq } from 'drizzle-orm';
import { payRate } from '@/db/schema';
import type { Tx } from '@/db/tx';

/** Count references without exposing pay terms; caller holds the role lock. */
export async function countRoleRateReferences(tx: Tx, businessId: string, roleId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(payRate)
    .where(and(eq(payRate.businessId, businessId), eq(payRate.roleId, roleId)));
  return row.n;
}
