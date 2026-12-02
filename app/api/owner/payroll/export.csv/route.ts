import type { NextRequest } from 'next/server';
import { createTranslator } from 'next-intl';
import { getPayrollExport, payrollCsv } from '@/modules/scheduling/server/payroll/export';
import { getNetPayEstimates } from '@/modules/scheduling/server/payroll/net/operations';
import { authJson } from '@/lib/auth/http';
import { apiError, foreignOrigin } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

/**
 * The payroll export as a download: `?periodId=<published schedule period>`.
 * `foreignOrigin` like the attendance export, because a download navigation
 * carries no `Origin`. The decimal separator follows the viewer's language:
 * a comma for Estonian, a point otherwise. With the net pay estimate on
 * (ADR 0034) the file gains the `estimate_…` columns, each row labelled.
 * The first download marks the period exported (ADR 0041).
 */
export async function GET(request: NextRequest) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await getPayrollExport(request, Object.fromEntries(request.nextUrl.searchParams), { download: true });
    if ('error' in result) return apiError(result.error);
    const estonian = request.cookies.get('locale')?.value === 'et';
    const estimates = await getNetPayEstimates(request, result);
    const note = createTranslator({ locale: estonian ? 'et' : 'en', messages: estonian ? et : en, namespace: 'NetPay' })('label');
    const { csv, filename } = payrollCsv(result, estonian,
      !('error' in estimates) && estimates.status === 'on' ? { ...estimates, note } : undefined);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    logAdminFailure('ownerPayrollExport');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
