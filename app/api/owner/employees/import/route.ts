import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { IMPORT_BODY_BYTES, importEmployees } from '@/lib/people/import';
import { importPayTerms } from '@/modules/scheduling/server/payroll/import-pay-terms';
import { apiError } from '@/lib/http/owner';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, IMPORT_BODY_BYTES);
    if ('error' in body) return body.error;
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const result = await importEmployees(request, body.data, locale, importPayTerms);
    if ('created' in result) return authJson(result, 201);
    return 'rows' in result ? apiError(result.error, { rows: result.rows }) : apiError(result.error);
  } catch {
    logAdminFailure('ownerEmployeeWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
