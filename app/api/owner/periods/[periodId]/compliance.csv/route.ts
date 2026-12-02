import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { apiError, foreignOrigin } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { complianceCsv, getCompliance } from '@/modules/scheduling/server/compliance';

/**
 * The compliance report as a download, the same read and the same refusals as
 * the page. `foreignOrigin` rather than `isSameOrigin`, like the attendance
 * export: a browser sends no `Origin` on the navigation a `<a download>`
 * makes, and a present but foreign origin is still refused.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ periodId: string }> }) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { periodId } = await params;
    const result = await getCompliance(request, periodId);
    if ('error' in result) return apiError(result.error);

    const { csv, filename } = complianceCsv(result.compliance);
    return new Response(csv, {
      headers: {
        // `charset` because the names in the file are Estonian.
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    logAdminFailure('ownerManagementRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
