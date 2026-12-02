import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError, foreignOrigin } from '@/lib/http/owner';
import { exportEmployees } from '@/lib/people/import';
import { writeXlsx } from '@/lib/people/xlsx';
import { importPayTerms } from '@/modules/scheduling/server/payroll/import-pay-terms';

/**
 * Everyone as an Excel file the import reads back: change the cells,
 * keep the ID column, import the file, and those people are updated. A
 * location manager's holds their people, without pay.
 *
 * `foreignOrigin` rather than `isSameOrigin`, like the other downloads: a
 * browser sends no `Origin` on the navigation an `<a download>` makes.
 */
export async function GET(request: NextRequest) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const { OwnerEmployees: t } = (await import(`../../../../../messages/${locale}.json`)).default;
    const headers = (t.importExportHeaders as string).split('|');
    const result = await exportEmployees(request, headers, importPayTerms);
    if ('error' in result) return apiError(result.error);
    // A manager's file has fewer columns (no pay): each keeps its own width.
    const widths = [14, 16, 28, 18, 24, 24, 10, 10, 13, 12, 14, 12, 38];

    return new Response(writeXlsx(t.importExportSheet as string, result.rows, result.rows[0].map((header) => widths[headers.indexOf(String(header))])), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${t.importExportName as string}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    logAdminFailure('ownerEmployeeExport');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
