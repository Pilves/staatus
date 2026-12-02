import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { exportDownload, foreignOrigin, apiError } from '@/lib/http/owner';
import { exportEmployeeData } from '@/lib/gdpr/portability';

/**
 * The same document, fulfilled by the Owner on the employee's behalf (§2.5).
 * Every section is read only after `exportEmployeeData` has confirmed the
 * employee is this tenant's.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { employeeId } = await params;
    const result = await exportEmployeeData(request, employeeId);
    if (!('export' in result)) return apiError(result.error);

    return exportDownload(result.export);
  } catch {
    logAdminFailure('gdprExportRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
