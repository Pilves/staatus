import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { location, schedulePeriod } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { uuidPattern } from '@/lib/people/input';
import {
  inLocationScope,
  tenantStaffAccess,
  type OwnerRequest,
  type TenantStaffAccess,
} from './access';
import { reviewPeriodInTransaction, type PeriodReview } from './review';
import { publishPeriodInTransaction } from './publish';
import { calendarOverstaffing, type CalendarOverstaffing } from './calendar-overstaffing';
import { recordShiftStates, shiftStates } from './shift-changes';

export type CalendarReview = {
  token: string;
  periods: PeriodReview[];
  untold: PeriodReview['untold'];
  overstaffing?: CalendarOverstaffing[];
  /** The original publish checks include carried-over warnings. */
  acknowledgementRequired?: boolean;
};
/** Business-local date and role pairs touched on either side of a change. */
export function changedReviewPairs(periods: PeriodReview[]): Set<string> {
  const pairs = new Set<string>();
  for (const period of periods) {
    const format = new Intl.DateTimeFormat('en-CA', { timeZone: period.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const openings = new Set(period.opened ?? []);
    for (const shift of [...period.diff.added, ...period.diff.changed, ...period.diff.removed, ...period.diff.unfilled.filter(entry => openings.has(entry.shiftId))]) {
      pairs.add(`${format.format(new Date(shift.start))}:${shift.roleId}`);
    }
  }
  return pairs;
}

/** Lock the venue and its version rows in deterministic order, as edits/generation do. */
export async function lockedReview(tx: Tx, access: TenantStaffAccess, venue: string) {
  const [loc] = await tx
    .select({ id: location.id })
    .from(location)
    .where(
      and(eq(location.id, venue), eq(location.businessId, access.businessId)),
    )
    .for('no key update');
  if (!loc) return { error: 'not_found' } as const;
  const periods = await tx
    .select()
    .from(schedulePeriod)
    .where(
      and(
        eq(schedulePeriod.businessId, access.businessId),
        eq(schedulePeriod.locationId, venue),
      ),
    )
    .orderBy(schedulePeriod.id)
    .for('update');
  if (periods.some((p) => p.status === 'generating'))
    return { error: 'calendar_busy' } as const;
  const drafts = periods.filter((p) => p.status === 'draft');
  const reviews: PeriodReview[] = [];
  const allOverrides: PeriodReview['overrides'][] = [];
  const untold = { noLogin: new Set<string>(), unlinked: new Set<string>() };
  for (const draft of drafts) {
    let unreachable: { noLogin: string[]; unlinked: string[] } = { noLogin: [], unlinked: [] };
    let warnings: PeriodReview['overrides'] = [];
    const result = await reviewPeriodInTransaction(tx, access, draft.id, people => { unreachable = people; }, all => { warnings = all; });
    if ('error' in result) return result;
    const r = result.review;
    // A changed note publishes too, though it is no shift change and tells nobody.
    if (r.comparedToVersion === null || r.diff.added.length || r.diff.changed.length || r.diff.removed.length || (r.opened?.length ?? r.diff.unfilled.length - r.openBefore) || r.diff.noted.length) {
      reviews.push(r);
      allOverrides.push(warnings);
      unreachable.noLogin.forEach(id => untold.noLogin.add(id));
      unreachable.unlinked.forEach(id => untold.unlinked.add(id));
    }
  }
  // Include unchanged shifts and their baseline too: an accepted swap, erasure,
  // generation, copied draft or manual edit must invalidate a prior review.
  const rows = await tx.execute(sql`
    select s.id, s.period_id, s.role_id, s.time_range::text, s.is_manual_override, s.note, a.employee_id,
      (lower(s.time_range) at time zone b.time_zone)::date::text as date, r.name as role_name
    from scheduling.shift s
    join scheduling.schedule_period p on p.id=s.period_id and p.business_id=s.business_id
    join public.business b on b.id=s.business_id
    join public.role r on r.id=s.role_id and r.business_id=s.business_id
    left join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id
    where s.business_id=${access.businessId} and p.location_id=${venue}
      and p.status in ('draft','published') order by s.id
  `);
  const included = new Set(reviews.map(review => review.periodId));
  const allOverstaffing = await calendarOverstaffing(tx, access.businessId, venue, rows.rows
    .filter(row => included.has(String(row.period_id)))
    .map(row => ({ date: String(row.date), roleId: String(row.role_id), roleName: String(row.role_name) })));
  const changedPairs = changedReviewPairs(reviews);
  const overstaffing = allOverstaffing.filter(warning => changedPairs.has(`${warning.date}:${warning.roleId}`));
  const acknowledgementRequired = allOverrides.some(warnings => warnings?.length) || allOverstaffing.length > 0;
  const token = createHash('sha256')
    .update(
      JSON.stringify([
        periods.map((p) => [p.id, p.status, p.version]),
        rows.rows,
        reviews,
        allOverrides,
        allOverstaffing,
      ]),
    )
    .digest('hex');
  return {
    review: {
      token,
      periods: reviews,
      untold: { noLogin: untold.noLogin.size, unlinked: untold.unlinked.size },
      overstaffing,
      acknowledgementRequired,
    },
  };
}
export async function reviewCalendar(request: OwnerRequest, venue: string) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(venue)) return { error: 'invalid_id' } as const;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' } as const;
  return withTenantContext(access.businessId, (tx) =>
    lockedReview(tx, access, venue),
  );
}
const input = z
  .object({
    venue: z.string().regex(uuidPattern),
    token: z.string().regex(/^[a-f0-9]{64}$/),
    action: z.enum(['publish', 'discard']),
    acknowledge: z.boolean(),
  })
  .strict();
class CalendarAbort extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export async function applyCalendarReview(
  request: OwnerRequest,
  body: unknown,
) {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = input.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  const { venue, token, action, acknowledge } = parsed.data;
  if (!inLocationScope(access, venue)) return { error: 'forbidden' } as const;
  try {
    return await withTenantContext(access.businessId, async (tx) => {
      const read = await lockedReview(tx, access, venue);
      if ('error' in read) return read;
      if (read.review.token !== token || !read.review.periods.length)
        return { error: 'review_stale' } as const;
      if (
        action === 'publish' &&
        read.review.periods.some((p) => p.overrides === null)
      )
        return { error: 'review_unavailable' } as const;
      if (
        action === 'publish' &&
        read.review.acknowledgementRequired &&
        !acknowledge
      )
        return { error: 'acknowledgement_required' } as const;
      for (const p of read.review.periods) {
        if (action === 'discard') {
          // Read before the cascade takes them; the period lock above holds the delete.
          await recordShiftStates(tx, access.businessId, access.userId, await shiftStates(tx, access.businessId, { periodIds: [p.periodId] }), 'discard');
          await tx
            .delete(schedulePeriod)
            .where(
              and(
                eq(schedulePeriod.businessId, access.businessId),
                eq(schedulePeriod.id, p.periodId),
                eq(schedulePeriod.status, 'draft'),
              ),
            );
        } else {
          const published = await publishPeriodInTransaction(
            tx,
            access,
            p.periodId,
          );
          if ('error' in published) throw new CalendarAbort(published.error);
        }
      }
      return { ok: true as const };
    });
  } catch (error) {
    if (error instanceof CalendarAbort) return { error: error.code };
    throw error;
  }
}
