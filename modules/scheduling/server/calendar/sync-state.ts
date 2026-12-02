import { sql, type SQL } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import type { Tx } from '@/db/tx';
import { uuidPattern } from '@/lib/people/input';
import { calendarOAuthConfig } from '@/lib/calendar/oauth';
import { inLocationScope, tenantStaffAccess, type OwnerRequest } from '../access';

export type PeriodSyncStatus = 'pending' | 'synced' | 'failed';
export type PeriodSyncState = { periodId: string; locationId: string; status: PeriodSyncStatus; finishedAt: string | null };

/**
 * Either marker a sync run leaves behind for the period aliased `p`: the job
 * released as `failed`, or one of the period's shifts left `failed`. Shared
 * with `hasFailedCalendarSync` so the two cannot drift.
 */
export function periodSyncFailedSql(businessId: string): SQL {
  return sql`(exists (
      select 1 from scheduling.calendar_sync_job j
      where j.business_id = ${businessId} and j.period_id = p.id and j.sync_status = 'failed'
    ) or exists (
      select 1 from scheduling.calendar_sync c
      join scheduling.shift s on s.id = c.shift_id and s.business_id = c.business_id
      where c.business_id = ${businessId} and s.period_id = p.id and c.sync_status = 'failed'
    ))`;
}

/**
 * Where each published period stands with Google Calendar (§3.5), read from
 * the markers the sync run leaves and nothing else, for one location or all.
 *
 * `pending` is a job that has not run since the period was published: no row
 * yet, `running`, or a result older than `published_at` — the version keeps
 * the draft's id, so an earlier run of the same row must not count.
 */
export async function periodSyncStates(tx: Tx, businessId: string, locationId?: string): Promise<PeriodSyncState[]> {
  const { rows } = await tx.execute(sql`
    select p.id, p.location_id,
      case
        when j.id is null or j.sync_status = 'running' or j.finished_at is null
          or (p.published_at is not null and j.finished_at < p.published_at) then 'pending'
        when ${periodSyncFailedSql(businessId)} then 'failed'
        else 'synced'
      end as status,
      extract(epoch from j.finished_at) * 1000 as finished_ms
    from scheduling.schedule_period p
    left join scheduling.calendar_sync_job j on j.period_id = p.id and j.business_id = p.business_id
    where p.business_id = ${businessId} and p.status = 'published'
      and ${locationId === undefined ? sql`true` : sql`p.location_id = ${locationId}`}
    order by p.start_date
  `);
  return rows.map((r) => ({
    periodId: String(r.id),
    locationId: String(r.location_id),
    status: r.status as PeriodSyncStatus,
    finishedAt: r.finished_ms === null ? null : new Date(Number(r.finished_ms)).toISOString(),
  }));
}

/**
 * The continuous calendar's post-publish read. `periods: null` means there is
 * nothing to wait for: Google is not configured here or the business is not
 * connected, so the workspace stops asking.
 */
export async function calendarSyncState(request: OwnerRequest, venue: string) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(venue)) return { error: 'invalid_id' } as const;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' } as const;
  if (!calendarOAuthConfig()) return { periods: null };
  return withTenantContext(access.businessId, async (tx) => {
    const connected = await tx.execute(sql`
      select 1 from scheduling.google_calendar_connection
      where business_id = ${access.businessId} and status = 'connected'
    `);
    if (!connected.rows.length) return { periods: null };
    return { periods: await periodSyncStates(tx, access.businessId, venue) };
  });
}
