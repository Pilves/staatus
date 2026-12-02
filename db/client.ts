import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import type { Tx } from './tx';

/**
 * Pooled connection to Postgres. The app MUST connect as a non-superuser role:
 * superusers bypass row-level security entirely, even with FORCE ROW LEVEL
 * SECURITY set (the project documentation §2.1). Enforced with the RLS
 * wrapper below.
 *
 * `max` 20 matches PgBouncer's DEFAULT_POOL_SIZE in the deploy compose files:
 * pg's default of 10 is below the parallel page reads, background prefetch and
 * calendar polling one app can have open. The worker shares this pool against
 * Postgres directly (ADR 0006), well inside its default 100 connections.
 */
export const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 20 });

export const db = drizzle(pool, { schema });

/**
 * Runs `fn` inside a transaction scoped to one tenant.
 *
 * `SET LOCAL` is issued via `set_config(name, value, true)` — a function call,
 * so the value is parameterised. `SET LOCAL app.current_business_id = $1` is
 * not valid SQL (SET takes no bind parameters), and interpolating a business id
 * into the string would be an injection vector.
 *
 * PgBouncer in transaction mode resets `SET LOCAL` at COMMIT, which is exactly
 * the scope we want: the tenant context can never leak to the next borrower of
 * the pooled connection (the project documentation §2.1).
 *
 * Whatever `fn` returns commits. A refusal after the first write must throw and
 * be turned into a result outside this call, or the write stays. See
 * `proposeSwap` in `modules/scheduling/server/swaps.ts` and `claimOpenShift` in
 * `modules/scheduling/server/open-shifts.ts` for both sides of that rule.
 */
export async function withTenantContext<T>(
  businessId: string,
  fn: (tx: Tx) => Promise<T>,
  parent?: Tx,
): Promise<T> {
  return (parent ?? db).transaction(async (tx) => {
    // SAVEPOINT release keeps SET LOCAL changes. Restore the caller’s scope
    // on success; rollback to the savepoint restores it on failure.
    const previous = parent && await tx.execute<{ scope: string | null }>(sql`select current_setting('app.current_business_id', true) as scope`);
    await tx.execute(
      sql`select set_config('app.current_business_id', ${businessId}, true)`,
    );
    const result = await fn(tx);
    if (previous) await tx.execute(sql`select set_config('app.current_business_id', ${previous.rows[0].scope ?? ''}, true)`);
    return result;
  });
}
