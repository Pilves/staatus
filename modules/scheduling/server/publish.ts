import type { Tx } from '@/db/tx';
import type { TenantStaffAccess } from './access';
import { and, eq, ne, sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { schedulePeriod } from '../../../db/schema/index';
import { enqueuePublishJobs } from '../jobs/scheduling-publish';
import { inLocationScope, locationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { uuidPattern } from '../../../lib/people/input';
import { carryOverRequests, closeDroppedApprovals } from './swaps';
import { carryOverCover } from './cover-carry-over';
import { recordShiftStates, shiftStates } from './shift-changes';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';

export type PublishError = OwnerAccessError | 'invalid_id' | 'not_draft';

export type PublishedPeriod = {
  id: string;
  status: 'published';
  // The column is nullable; publishing is the write that fills it.
  publishedAt: string | null;
  supersededPeriodId: string | null;
};

/**
 * Publishes a draft (§3.1 step 4). One transaction moves the draft to
 * `published`, retires the version it replaces and writes both queue rows, so
 * there is never a published period without its jobs or a job for a publish
 * that rolled back. Delivery itself is a consumer's problem — publish must not
 * wait on Telegram or Google.
 *
 * The published period is never edited afterwards: a change is a new draft for
 * the same range, which supersedes this one when it publishes in turn.
 */
export async function publishPeriod(
  request: OwnerRequest,
  periodId: string,
): Promise<{ period: PublishedPeriod } | { error: PublishError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, tx => publishPeriodInTransaction(tx, access, periodId));
}

/** Internal composition seam; callers must authorize and use a tenant transaction. */
export async function publishPeriodInTransaction(tx: Tx, access: TenantStaffAccess, periodId: string): Promise<{ period: PublishedPeriod } | { error: PublishError }> {
    // The status predicate is the lock, as it is for the generator (§3.4):
    // two owners publishing the same draft contend on this row and exactly one
    // of them gets the update, so the jobs are enqueued once.
    const [published] = await tx
      .update(schedulePeriod)
      .set({ status: 'published', publishedAt: sql`now()` })
      .where(and(
        eq(schedulePeriod.id, periodId),
        eq(schedulePeriod.businessId, access.businessId),
        eq(schedulePeriod.status, 'draft'),
        locationScope(access, schedulePeriod.locationId),
      ))
      .returning({
        id: schedulePeriod.id,
        locationId: schedulePeriod.locationId,
        startDate: schedulePeriod.startDate,
        endDate: schedulePeriod.endDate,
        publishedAt: schedulePeriod.publishedAt,
        previousVersionId: schedulePeriod.previousVersionId,
      });

    if (!published) {
      const [existing] = await tx
        .select({ locationId: schedulePeriod.locationId })
        .from(schedulePeriod)
        .where(and(eq(schedulePeriod.id, periodId), eq(schedulePeriod.businessId, access.businessId)));
      if (!existing) return { error: 'not_found' as PublishError };
      // The scope predicate above also withholds the update, so an out-of-scope
      // draft would otherwise read as `not_draft`.
      if (!inLocationScope(access, existing.locationId)) return { error: 'forbidden' as PublishError };
      return { error: 'not_draft' as PublishError };
    }

    // The version this one replaces stops being the published schedule for the
    // range. Retiring it is a status change on the old row, never an edit of
    // its shifts — §3.1 forbids modifying a published schedule in place.
    const [superseded] = await tx
      .update(schedulePeriod)
      .set({ status: 'superseded' })
      .where(and(
        eq(schedulePeriod.businessId, access.businessId),
        eq(schedulePeriod.locationId, published.locationId),
        eq(schedulePeriod.startDate, published.startDate),
        eq(schedulePeriod.endDate, published.endDate),
        eq(schedulePeriod.status, 'published'),
        ne(schedulePeriod.id, published.id),
      ))
      .returning({ id: schedulePeriod.id });

    // Undecided swaps and claims follow their shift into this version, or are
    // closed with a notice — never left on a schedule nobody works any more.
    // An approved claim or swap this version does not keep is closed with a notice too.
    // Asks to cover do the same (ADR 0068), after the shifts were locked above.
    if (superseded) {
      await carryOverRequests(tx, access.businessId, published.id, superseded.id);
      await closeDroppedApprovals(tx, access.businessId, published.id, superseded.id);
      await carryOverCover(tx, access.businessId, published.id, superseded.id);
    }

    await enqueuePublishJobs(tx, { businessId: access.businessId, periodId: published.id }, published.previousVersionId !== null);
    // Each shift of the version says who published it.
    await recordShiftStates(tx, access.businessId, access.userId, await shiftStates(tx, access.businessId, { periodIds: [published.id] }), 'publish');

    return {
      period: {
        id: published.id,
        status: 'published' as const,
        publishedAt: published.publishedAt?.toISOString() ?? null,
        supersededPeriodId: superseded?.id ?? null,
      },
    };
}
