import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin } from '../../../../../lib/auth/http';
import { ownerAccess } from '../../../../../lib/auth/owner-access';
import { billingResponse } from '../../../../../lib/billing/http';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'forbidden' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return billingResponse(access);
    return authJson({ error: 'portal_retired' }, 410);
  }
  catch { return authJson({ error: 'billing_unavailable' }, 503); }
}
