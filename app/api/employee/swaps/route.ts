import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { apiError } from '@/lib/http/owner';
import { listMySwaps, proposeSwap } from '@/modules/scheduling/server/swaps';

export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listMySwaps(request);
    return 'outgoing' in result ? authJson(result) : apiError(result.error);
  } catch {
    logAdminFailure('employeeSwapRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const result = await proposeSwap(request, body.data);
    return 'swap' in result ? authJson(result, 201) : apiError(result.error);
  } catch {
    logAdminFailure('employeeSwapWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
