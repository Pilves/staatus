import { NextResponse, type NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { createNextVersion } from '@/modules/scheduling/server/periods';
import { apiError } from '@/lib/http/owner';

/**
 * Creates (or reuses) the next version of a published period, as a copy of it.
 *
 * Two callers. The period page posts JSON and reads the new period back. Today's
 * "Fill →" on a published gap is a plain `<form method="post">` carrying the
 * gap's `shiftId`, so it needs no client script: that post is answered with a
 * 303 to the next version with the matching shift's panel open (`?shift=`),
 * and a refusal lands on the published period, which says why it is read-only.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ periodId: string }> },
) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const form = request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ?? false;
  try {
    const { periodId } = await params;
    const body: unknown = form
      ? Object.fromEntries(await request.formData())
      : await request.json().catch(() => null);
    const shiftId = body !== null && typeof body === 'object' && typeof (body as { shiftId?: unknown }).shiftId === 'string'
      ? (body as { shiftId: string }).shiftId
      : undefined;
    const result = await createNextVersion(request, periodId, shiftId);

    if (form) {
      // The Overview's "plan missing shifts" names the day, so the draft opens on it.
      const date = body !== null && typeof body === 'object' && typeof (body as { date?: unknown }).date === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test((body as { date: string }).date) ? (body as { date: string }).date : null;
      const query = 'period' in result && result.shiftId ? `?shift=${result.shiftId}` : date ? `?date=${date}` : '';
      const target = 'period' in result
        ? `/owner/periods/${result.period.id}${query}`
        : `/owner/periods/${encodeURIComponent(periodId)}`;
      // Relative, as the Google callback does: the request behind the proxy may
      // not carry the scheme or port the browser used.
      return new NextResponse(null, { status: 303, headers: { Location: target, 'Cache-Control': 'no-store' } });
    }
    return 'period' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerLocationWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
