import type { NextRequest } from 'next/server';
import { exportPeriodCsv } from '@/modules/attendance/server/export';
import { attendanceError } from '@/modules/attendance/server/http';
import { authJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { foreignOrigin } from '@/lib/http/owner';

/**
 * The period report as a download: `?from=YYYY-MM-DD&to=YYYY-MM-DD` with an
 * optional `&locationId=`, the same query and the same refusals as
 * `/api/owner/attendance/period`.
 *
 * `foreignOrigin` rather than `isSameOrigin`, like the GDPR export routes: a
 * browser sends no `Origin` on the navigation a `<a download>` makes, so the
 * strict check would refuse the very request the `Content-Disposition` exists
 * for. A present but foreign origin is still refused.
 */
export async function GET(request: NextRequest) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const query = Object.fromEntries(request.nextUrl.searchParams);
    const result = await exportPeriodCsv(request, query);
    if ('error' in result) return attendanceError(result.error);

    return new Response(result.csv, {
      headers: {
        // `charset` because the names in the file are Estonian.
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    logAdminFailure('ownerAttendanceExport');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
