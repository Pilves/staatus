import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { IMPORT_BODY_BYTES, previewEmployeeImport } from '@/lib/people/import';
import { importPayTerms } from '@/modules/scheduling/server/payroll/import-pay-terms';
import { apiError } from '@/lib/http/owner';

// Writes nothing: confirming the preview is `POST ../import`.
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, IMPORT_BODY_BYTES);
    if ('error' in body) return body.error;
    const result = await previewEmployeeImport(request, body.data, importPayTerms);
    return 'rows' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
