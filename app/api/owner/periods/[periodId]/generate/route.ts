import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { periodLocation } from '@/modules/scheduling/server/periods';
import { apiError } from '@/lib/http/owner';
import { generateSchedule, type GenerateScheduleError } from '@/modules/scheduling/server/generator/run';

/**
 * Status per generator error. Mapped here rather than in `lib/http/owner.ts`
 * because these codes belong to one operation: `generation_in_progress` is a
 * conflict on the §3.4 claim, and `accounting_window_too_short` is the location's
 * configuration, not the request's.
 */
const statuses: Record<GenerateScheduleError, number> = {
  module_disabled: 403,
  subscription_required: 403,
  period_not_found: 404,
  generation_in_progress: 409,
  accounting_window_too_short: 400,
  unknown_jurisdiction: 409,
};

/**
 * Generates the draft for one period
 * (the project documentation §3.1 step 2).
 *
 * The body carries one optional choice, `{ "mode": "all" }` for "Regenerate
 * everything"; anything else fills a next version's open shifts only (§3.1
 * "Next version"). `businessId` comes from `tenantStaffAccess`, which
 * reparses the actual host and rechecks the membership, so no caller can name
 * the tenant whose schedule it generates — the period id is scoped to that
 * business, and a period of another tenant reads as absent. A period this
 * tenant does hold is then checked against the caller's locations, so a manager
 * cannot generate for one they do not hold (§3.6); an absent period keeps the
 * generator's own `period_not_found`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const access = await tenantStaffAccess(request);
    if ('error' in access) return apiError(access.error);

    const { periodId } = await params;
    if (!uuidPattern.test(periodId)) return apiError('invalid_id');

    const locationId = await periodLocation(access, periodId);
    if (locationId !== null && !inLocationScope(access, locationId)) return apiError('forbidden');

    const body: unknown = await request.json().catch(() => null);
    const mode = body !== null && typeof body === 'object' && (body as { mode?: unknown }).mode === 'all' ? 'all' : 'fill';
    const rawRange = body !== null && typeof body === 'object' ? (body as { range?: unknown }).range : undefined;
    let range: { startDate: string; endDate: string } | undefined;
    if (rawRange !== undefined) {
      if (mode !== 'fill' || !rawRange || typeof rawRange !== 'object') return apiError('invalid_request');
      const candidate = rawRange as { startDate?: unknown; endDate?: unknown };
      const start = isoDateValue.safeParse(candidate.startDate), end = isoDateValue.safeParse(candidate.endDate);
      if (!start.success || !end.success || start.data > end.data) return apiError('invalid_request');
      range = { startDate: start.data, endDate: end.data };
    }
    const result = await generateSchedule({ businessId: access.businessId, periodId, mode, userId: access.userId, range });
    if (result.error !== null) return authJson({ error: result.error }, statuses[result.error]);
    return authJson({
      assignedCount: result.assignments.length,
      unfilled: result.unfilled,
    });
  } catch {
    logAdminFailure('ownerPeriodGenerate');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
