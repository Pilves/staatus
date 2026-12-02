import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../../db/client';
import { uuidPattern } from '../../../../lib/people/input';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '@/modules/scheduling/server/access';
import { isCalendarConfigured } from '../../../../lib/calendar/auth';
import { periodSyncFailedSql } from './sync-state';

/**
 * Whether a published period has a calendar sync to retry (§3.5), so the
 * period page offers "Retry calendar sync" only when there is one. Read-only.
 *
 * Failed is either marker the sync run leaves: the period's job released as
 * `failed`, or a `calendar_sync` row of one of its shifts left `failed`. The
 * same authority and the same refusals as `retryCalendarSync`, so the item is
 * never offered to someone the retry would refuse.
 */
export async function hasFailedCalendarSync(
  request: OwnerRequest,
  periodId: string,
): Promise<{ failed: boolean } | { error: OwnerAccessError | 'invalid_id' }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  if (!isCalendarConfigured()) return { failed: false };
  const { businessId } = access;

  return withTenantContext(businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select ${periodSyncFailedSql(businessId)} as failed
      from scheduling.schedule_period p
      where p.id = ${periodId} and p.business_id = ${businessId} and p.status = 'published'
    `);
    return { failed: rows.length > 0 && rows[0].failed === true };
  });
}
