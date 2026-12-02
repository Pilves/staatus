import { pool } from '@/db/client';

// Readiness must answer from the pool the application actually uses: a probe on
// a private connection can succeed while the pool is exhausted or misconfigured,
// and one connection per probe spends a slot on the managed database every few
// seconds — including during the deploy health gate, right after migrations.
const READINESS_TIMEOUT_MS = 2000;

/**
 * One pooled query that settles within the readiness deadline or rejects.
 * `query_timeout` is a per-query option pg reads at runtime but @types/pg omits
 * from `QueryConfig`, so the config is built as a variable rather than inline.
 * It bounds the server round trip, but not the wait for a free pooled
 * connection or a stalled handshake; the deadline bounds those.
 */
export async function boundedQuery<Row extends Record<string, unknown>>(text: string): Promise<Row[]> {
  const config = { text, query_timeout: READINESS_TIMEOUT_MS };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('readiness_deadline')), READINESS_TIMEOUT_MS);
    });
    const result = await Promise.race([pool.query<Row>(config), deadline]);
    return result.rows;
  } finally {
    // A probe that gave up must not hold a timer open for the rest of the deadline.
    clearTimeout(timer);
  }
}
