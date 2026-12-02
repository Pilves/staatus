import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../../db/client';
import { enqueueCalendarSync } from '../../jobs/scheduling-publish';
import { uuidPattern } from '../../../../lib/people/input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '@/modules/scheduling/server/access';
import { isCalendarConfigured } from '../../../../lib/calendar/auth';

export type CalendarRetryError =
  | OwnerAccessError
  | 'invalid_id'
  | 'not_published'
  | 'calendar_not_configured';

/**
 * "Retry all failed" for one published period
 * (the project documentation §3.5).
 *
 * It enqueues the sync job and nothing else. The run itself re-sends every
 * `calendar_sync` row that is not `synced` and deletes whatever the calendar
 * still holds for a shift that is gone, so "all failed" needs no list of its
 * own — and a period with nothing failed re-syncs to zero calls. Nothing is
 * cleared here either: a failed run leaves the lock at `failed`, which the
 * claim already takes over, and a dead run's `running` claim expires.
 *
 * Never inline: a manager pressing retry must not wait on Google.
 */
export async function retryCalendarSync(
  request: OwnerRequest,
  periodId: string,
): Promise<{ retry: { periodId: string; queued: true } } | { error: CalendarRetryError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  if (!isCalendarConfigured()) return { error: 'calendar_not_configured' };

  return withTenantContext(access.businessId, async (tx) => {
    const period = await tx.execute(sql`
      select status from scheduling.schedule_period
      where id = ${periodId} and business_id = ${access.businessId}
    `);
    if (period.rows.length === 0) return { error: 'not_found' as CalendarRetryError };
    // A draft has never been on the calendar and a superseded version has
    // already handed its events to the one that replaced it.
    if (String(period.rows[0].status) !== 'published') return { error: 'not_published' as CalendarRetryError };

    await enqueueCalendarSync(tx, { businessId: access.businessId, periodId });
    return { retry: { periodId, queued: true as const } };
  });
}

/**
 * "Retry sync" on a Settings → Calendar location row: the same re-queue as
 * above for every published period at that location that carries either
 * failure marker `hasFailedCalendarSync` reads. One job per period, as a
 * publish would enqueue it.
 */
export async function retryLocationCalendarSync(
  request: OwnerRequest,
  locationId: string,
): Promise<{ retry: { periodIds: string[] } } | { error: OwnerAccessError | 'invalid_id' | 'calendar_not_configured' }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(locationId)) return { error: 'invalid_id' };
  if (!isCalendarConfigured()) return { error: 'calendar_not_configured' };

  return withTenantContext(access.businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select p.id from scheduling.schedule_period p
      where p.business_id = ${access.businessId} and p.location_id = ${locationId} and p.status = 'published'
        and (exists (
          select 1 from scheduling.calendar_sync_job j
          where j.business_id = p.business_id and j.period_id = p.id and j.sync_status = 'failed'
        ) or exists (
          select 1 from scheduling.calendar_sync c
          join scheduling.shift s on s.id = c.shift_id and s.business_id = c.business_id
          where c.business_id = p.business_id and s.period_id = p.id and c.sync_status = 'failed'
        ))
    `);
    const periodIds = rows.map((row) => String(row.id));
    for (const periodId of periodIds) await enqueueCalendarSync(tx, { businessId: access.businessId, periodId });
    return { retry: { periodIds } };
  });
}
