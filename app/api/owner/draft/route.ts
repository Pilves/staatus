import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { clearDraft, previewClearDraft } from '@/modules/scheduling/server/draft';

/** "Clear this draft": GET counts what would go, POST removes it under the review token (ADR 0042). */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const result = await previewClearDraft(request, params.get('venue') ?? '', params.get('period') ?? undefined);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await clearDraft(request, body.data);
    return 'error' in result
      ? result.error === 'review_stale' ? authJson(result, 409) : apiError(result.error)
      : authJson(result);
  } catch {
    logAdminFailure('ownerPublishWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
