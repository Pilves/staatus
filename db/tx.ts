import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type * as schema from './schema/index';

// The transaction handle `withTenantContext` hands to its callback.
export type Tx = PgTransaction<NodePgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

/**
 * Postgres `exclusion_violation` — the overlap guard, not a bug. Drizzle wraps
 * the driver's error in one of its own, so the chain is walked rather than the
 * top-level code read.
 */
export function isOverlapViolation(error: unknown): boolean {
  let cursor: unknown = error;
  while (typeof cursor === 'object' && cursor !== null) {
    if ((cursor as { code?: unknown }).code === '23P01') return true;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}
