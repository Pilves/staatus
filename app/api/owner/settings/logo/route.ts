import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { MAX_LOGO_BYTES } from '@/lib/branding/logo';
import { setOwnerLogo, clearOwnerLogo } from '@/lib/owner/settings';

const errorStatus: Record<string, number> = {
  invalid_request: 400,
  too_large: 413,
  unsupported_type: 415,
  not_found: 404,
  unauthorized: 401,
  forbidden: 403,
};

// Multipart framing overhead added as in the admin route.
const MAX_BODY_BYTES = MAX_LOGO_BYTES + 4096;

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    return authJson({ error: 'too_large' }, 413);
  }

  try {
    const form = await request.formData().catch(() => null);
    if (!form) return authJson({ error: 'invalid_request' }, 400);
    const result = await setOwnerLogo(request, form.get('logo'));
    return 'error' in result ? authJson({ error: result.error }, errorStatus[result.error] ?? 400) : authJson(result);
  } catch {
    logAdminFailure('ownerSettingsWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await clearOwnerLogo(request);
    return 'error' in result ? authJson({ error: result.error }, errorStatus[result.error] ?? 400) : authJson(result);
  } catch {
    logAdminFailure('ownerSettingsWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
