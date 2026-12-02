import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { exportDownload, foreignOrigin, apiError } from '@/lib/http/owner';
import { exportMyData } from '@/lib/gdpr/portability';

/**
 * Article 20: everything held about the signed-in employee (§2.5).
 * `exportMyData` assembles the document in one tenant transaction, one section
 * per module, each through that module's own read.
 */
export async function GET(request: NextRequest) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await exportMyData(request);
    if (!('export' in result)) return apiError(result.error);

    return exportDownload(result.export);
  } catch {
    logAdminFailure('gdprExportRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
