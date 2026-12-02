import { sql, type SQL } from 'drizzle-orm';

/**
 * When a person's leaving takes effect: the start of their left date in the
 * business's time zone (ADR 0061, 0033). `employee` is the alias of a
 * `public.employee` row in the caller's statement — a name written in code,
 * never input. Null while they have not left, so a comparison with it is too.
 */
export const leftAt = (employee: string) =>
  sql.raw(`(${employee}.left_on::timestamp at time zone (select b.time_zone from public.business b where b.id = ${employee}.business_id))`);

/**
 * Whether that person has left by the instant `at`: a shift's start for
 * scheduling, `now` for access, notifications and the kiosk. From their
 * left date on they are in no pool, get no message and cannot sign in here.
 */
export const leftBy = (employee: string, at: SQL) => sql`coalesce(${at} >= ${leftAt(employee)}, false)`;
