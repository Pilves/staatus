import { sql } from 'drizzle-orm';
import type { Tx } from '../../../db/tx';
import { notifyCover } from './notifications/cover-notify';

// Kept out of `cover.ts` so the publish path does not import the cover
// module's dependencies (drafts, periods, precheck), which import back.
/**
 * Undecided requests outlive the version they were asked on (ADR
 * 0068), as swaps and claims do (`carryOverRequests`). Runs in the publish
 * transaction, after `supersededId` stopped being the published schedule and
 * its shifts were locked, which is the lock every writer of a request takes
 * first: an ask, answer or confirmation racing this publish either committed
 * before it and is carried, or waits and then finds its shift superseded.
 *
 * Each `pending` or `accepted` request moves, status and deadline kept, to
 * the same slot's shift in `periodId` (the same lineage first) when that one
 * is still open, has not started and has no undecided request of the same
 * person. Otherwise the new version filled, moved or dropped the shift: the
 * request is withdrawn and the person is told (`cover_closed`). Nothing is
 * assigned here; a request never counts as filled.
 */
export async function carryOverCover(tx: Tx, businessId: string, periodId: string, supersededId: string): Promise<void> {
  await tx.execute(sql`
    update scheduling.cover_request r set status = 'expired'
    from scheduling.shift s
    where s.id = r.shift_id and s.business_id = r.business_id and s.period_id = ${supersededId}
      and r.business_id = ${businessId} and r.status in ('pending', 'accepted') and r.expires_at <= now()
  `);
  const { rows } = await tx.execute(sql`
    select r.id, r.shift_id, r.employee_id
    from scheduling.cover_request r
    join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
    where r.business_id = ${businessId} and s.period_id = ${supersededId} and r.status in ('pending', 'accepted')
    order by lower(s.time_range), r.id
  `);
  const closed: string[] = [];
  for (const row of rows) {
    const { rows: match } = await tx.execute(sql`
      select d.id
      from scheduling.shift s
      join scheduling.shift d
        on d.period_id = ${periodId} and d.business_id = s.business_id
        and d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range
      where s.id = ${String(row.shift_id)} and s.business_id = ${businessId}
        and lower(d.time_range) > now()
        and not exists (select 1 from scheduling.shift_assignment a where a.shift_id = d.id and a.business_id = d.business_id)
        and not exists (
          select 1 from scheduling.cover_request o
          where o.shift_id = d.id and o.business_id = d.business_id and o.employee_id = ${String(row.employee_id)}
            and o.status in ('pending', 'accepted')
        )
      order by (d.lineage_id = s.lineage_id) desc, d.id
      limit 1
    `);
    if (match.length > 0) {
      await tx.execute(sql`
        update scheduling.cover_request set shift_id = ${String(match[0].id)}
        where id = ${String(row.id)} and business_id = ${businessId}
      `);
    } else {
      await tx.execute(sql`
        update scheduling.cover_request set status = 'withdrawn', decided_at = now()
        where id = ${String(row.id)} and business_id = ${businessId}
      `);
      closed.push(String(row.id));
    }
  }
  // The manager published; the person asked did nothing, so they are told.
  await notifyCover(tx, businessId, closed, 'cover_closed', null);
}
