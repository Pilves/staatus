import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { setOwnerBreakRule } from '@/lib/owner/settings';

/** The break rule a new shift takes: `{ minutes, afterMinutes }`. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await setOwnerBreakRule(request, body.data);
    if ('error' in result) {
      const status = {
        unauthorized: 401, forbidden: 403, not_found: 404,
        invalid_request: 400,
      }[result.error];
      return authJson({ error: result.error }, status);
    }
    return authJson(result);
  } catch {
    logAdminFailure('ownerSettingsWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
