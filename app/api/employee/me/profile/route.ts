import type { NextRequest } from 'next/server';
import { updateMyProfile } from '@/lib/people/profile';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';

/** The signed-in employee edits their own name, phone and date of birth: `{ firstName, lastName, phone, dateOfBirth }` → `{ profile }`. */
export async function PUT(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await updateMyProfile(request, body.data);
    return 'profile' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('profileWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
